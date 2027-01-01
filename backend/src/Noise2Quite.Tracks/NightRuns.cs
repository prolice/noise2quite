using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Azure.Cosmos;

namespace Noise2Quite.Tracks;

/// <summary>Asked by an administrator: compute some days again, or only what they lack.</summary>
/// <param name="From">First day at the airport, <paramref name="To"/> the last one.</param>
/// <param name="Flights">Read the flights again from the archives (minutes per day) before the noise.</param>
/// <param name="PointId">Only this station. Null: see <paramref name="PointIds"/>.</param>
/// <param name="OnlyMissing">Flights and noise that are already there stay as they are.</param>
/// <param name="Airport">Null: the first airport of the site.</param>
/// <param name="PointIds">Only these stations. Null: all the public ones.</param>
/// <param name="Days">Only these days, when they do not all follow one another. Null: every day of the period.</param>
public sealed record RunRequest(string Id, DateTime AskedUtc, string? AskedBy, DateOnly From, DateOnly To, bool Flights, string? PointId = null, bool OnlyMissing = false, string? Airport = null,
    IReadOnlyList<string>? PointIds = null, IReadOnlyList<DateOnly>? Days = null)
{
    /// <summary>The latest first.</summary>
    public IReadOnlyList<DateOnly> AllDays() => Days is { Count: > 0 } some ? some.Distinct().OrderDescending().ToList()
        : Enumerable.Range(0, Math.Max(0, To.DayNumber - From.DayNumber + 1)).Select(i => To.AddDays(-i)).ToList();
    /// <summary>Null: all of them.</summary>
    public IReadOnlyList<string>? Stations() => PointIds is { Count: > 0 } ? PointIds : PointId is null ? null : [PointId];
}

public enum RunKind  { Flights, Noise, Links }
public enum RunState { Running, Done, Failed, Skipped }

/// <param name="Count">Passages for the flights, stations for the noise.</param>
public sealed record RunStep(RunKind Kind, DateOnly Date, RunState State, int Count, double Seconds, string? Message = null, string? Airport = null);

public sealed record RunLine(DateTime Utc, string Level, string Text);

/// <summary>What one run of the agent did, minute after minute.</summary>
/// <param name="Request">Null: the run of every morning.</param>
/// <param name="SeenUtc">Last sign of life: a run that is silent for too long was cut.</param>
/// <param name="Planned">Steps known so far, those done included.</param>
/// <param name="Lines">Null in a list of runs.</param>
/// <param name="Agent">Version of the agent, and its commit after a "+". Null: before 0.6.1.</param>
public sealed record NightRun(
    string Id, RunRequest? Request, DateTime StartUtc, DateTime? EndUtc, DateTime SeenUtc, RunState State, string? Current, int Planned,
    IReadOnlyList<RunStep> Steps, IReadOnlyList<RunLine>? Lines, string? Agent = null)
{
    public static readonly TimeSpan Silence = TimeSpan.FromMinutes(5);
    public bool IsCut(DateTime now) => State == RunState.Running && now - SeenUtc > Silence;
}

/// <summary>Told what is being done, day after day.</summary>
public interface IRunProgress
{
    void Plan(int steps);
    void Start(RunKind kind, DateOnly date, string airport);
    void End(RunState state, int count, string? message = null);
}

public interface IRunStore
{
    Task SaveAsync(NightRun run, CancellationToken ct);
    /// <summary>Without their lines, the latest first.</summary>
    Task<IReadOnlyList<NightRun>> ListAsync(DateTime fromUtc, CancellationToken ct);
    Task<NightRun?> ReadAsync(string id, CancellationToken ct);
    /// <summary>The agent wakes up when a request arrives.</summary>
    Task AskAsync(RunRequest request, CancellationToken ct);
    /// <summary>Those of the last day, started or not.</summary>
    Task<IReadOnlyList<RunRequest>> RequestsAsync(CancellationToken ct);
}

/// <summary>The runs are beside the tracks, written by the agent only; the requests in their own container, the only one the site can write in.</summary>
public sealed class CosmosRunStore(Container tracks, Container requests, string airport) : IRunStore
{
    private const int KeepDays = 90;
    private string Partition => $"runs|{airport}";

    public sealed record RunDocument(string Id, string Day, NightRun Run, int Ttl);
    public sealed record RequestDocument(string Id, string Airport, RunRequest Request, int Ttl);

    public Task SaveAsync(NightRun run, CancellationToken ct)
        => tracks.UpsertItemAsync(new RunDocument(run.Id, Partition, run, KeepDays * 86400), new PartitionKey(Partition),
            new ItemRequestOptions { EnableContentResponseOnWrite = false }, ct);

    public async Task<IReadOnlyList<NightRun>> ListAsync(DateTime fromUtc, CancellationToken ct)
    {
        const string fields = "id, request, startUtc, endUtc, seenUtc, state, current, planned, steps, agent";
        var query = new QueryDefinition("SELECT " + string.Join(", ", fields.Split(", ").Select(f => $"c.run[\"{f}\"]")) + " FROM c WHERE c.id >= @from")
            .WithParameter("@from", IdOf(fromUtc));
        return (await Read<NightRun>(tracks, query, Partition, ct)).OrderByDescending(r => r.Id, StringComparer.Ordinal).ToList();
    }

    public async Task<NightRun?> ReadAsync(string id, CancellationToken ct)
    {
        try { return (await tracks.ReadItemAsync<RunDocument>(id, new PartitionKey(Partition), cancellationToken: ct)).Resource.Run; }
        catch (CosmosException ex) when (ex.StatusCode == HttpStatusCode.NotFound) { return null; }
    }

    public Task AskAsync(RunRequest request, CancellationToken ct)
        => requests.CreateItemAsync(new RequestDocument(request.Id, airport, request, 86400), new PartitionKey(airport), cancellationToken: ct);

    public async Task<IReadOnlyList<RunRequest>> RequestsAsync(CancellationToken ct)
        => (await Read<RequestDocument>(requests, new QueryDefinition("SELECT * FROM c"), airport, ct)).Select(d => d.Request).ToList();

    private static async Task<List<T>> Read<T>(Container container, QueryDefinition query, string partition, CancellationToken ct)
    {
        var found = new List<T>();
        using var pages = container.GetItemQueryIterator<T>(query, requestOptions: new QueryRequestOptions { PartitionKey = new PartitionKey(partition), MaxItemCount = -1 });
        while (pages.HasMoreResults) found.AddRange(await pages.ReadNextAsync(ct));
        return found;
    }

    /// <summary>In the order of time.</summary>
    public static string IdOf(DateTime utc) => $"{utc:yyyyMMdd'T'HHmmssfff}";
}

/// <summary>One file per run and per request, to try without Azure.</summary>
public sealed class FolderRunStore(string folder) : IRunStore
{
    private static readonly JsonSerializerOptions Json = new() { Converters = { new JsonStringEnumConverter() } };
    private string Runs     => Path.Combine(folder, "runs");
    private string Requests => Path.Combine(folder, "requests");

    public Task SaveAsync(NightRun run, CancellationToken ct) => Write(Runs, run.Id, run, ct);
    public Task AskAsync(RunRequest request, CancellationToken ct) => Write(Requests, request.Id, request, ct);

    public async Task<IReadOnlyList<NightRun>> ListAsync(DateTime fromUtc, CancellationToken ct)
        => (await Read<NightRun>(Runs, ct)).Where(r => r.StartUtc >= fromUtc).OrderByDescending(r => r.Id, StringComparer.Ordinal).Select(r => r with { Lines = null }).ToList();
    public async Task<NightRun?> ReadAsync(string id, CancellationToken ct) => (await Read<NightRun>(Runs, ct)).FirstOrDefault(r => r.Id == id);
    public async Task<IReadOnlyList<RunRequest>> RequestsAsync(CancellationToken ct) => await Read<RunRequest>(Requests, ct);

    private static async Task Write<T>(string place, string id, T value, CancellationToken ct)
    {
        Directory.CreateDirectory(place);
        var path = Path.Combine(place, id + ".json");
        await File.WriteAllBytesAsync(path + ".part", JsonSerializer.SerializeToUtf8Bytes(value, Json), ct);
        File.Move(path + ".part", path, overwrite: true);
    }

    private static async Task<List<T>> Read<T>(string place, CancellationToken ct)
    {
        var found = new List<T>();
        if (Directory.Exists(place))
            foreach (var file in Directory.GetFiles(place, "*.json")) found.Add(JsonSerializer.Deserialize<T>(await File.ReadAllBytesAsync(file, ct), Json)!);
        return found;
    }
}
