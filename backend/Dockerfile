# ── Stage 1: Build ────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src

COPY ["Directory.Build.props", "Directory.Packages.props", "./"]
COPY ["src/Noise2Quite.Api/Noise2Quite.Api.csproj", "src/Noise2Quite.Api/packages.lock.json", "src/Noise2Quite.Api/"]
COPY ["src/Noise2Quite.Tracks/Noise2Quite.Tracks.csproj", "src/Noise2Quite.Tracks/packages.lock.json", "src/Noise2Quite.Tracks/"]
RUN dotnet restore "src/Noise2Quite.Api/Noise2Quite.Api.csproj" --locked-mode

COPY . .
RUN dotnet publish "src/Noise2Quite.Api/Noise2Quite.Api.csproj" \
      --configuration Release \
      --output /app/publish \
      --no-restore

# ── Stage 2: Runtime ──────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

# curl needed for the HEALTHCHECK below; installed before USER so the
# unprivileged user can still execute it (curl is owned by root, 0755).
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

# Non-root user for security hardening
# (UID predefined by the official .NET images).
USER $APP_UID

COPY --from=build /app/publish .

# Azure App Service sets PORT via the WEBSITES_PORT environment variable.
# Default: 8080 for non-root containers.
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080

# Container-level liveness probe — Azure App Service uses healthCheckPath
# instead, but this makes `docker run` / Compose / k8s consumers report status
# without extra configuration.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://localhost:8080/health || exit 1

ENTRYPOINT ["dotnet", "Noise2Quite.Api.dll"]

