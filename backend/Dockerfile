# ── Stage 1: Build ────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src

COPY ["src/Noise2Quite.Api/Noise2Quite.Api.csproj", "src/Noise2Quite.Api/"]
RUN dotnet restore "src/Noise2Quite.Api/Noise2Quite.Api.csproj"

COPY . .
RUN dotnet publish "src/Noise2Quite.Api/Noise2Quite.Api.csproj" \
      --configuration Release \
      --output /app/publish \
      --no-restore

# ── Stage 2: Runtime ──────────────────────────────────────────────────────────
FROM mcr.microsoft.com/dotnet/aspnet:8.0 AS runtime
WORKDIR /app

# curl needed for the HEALTHCHECK below; installed before USER appuser so the
# unprivileged user can still execute it (curl is owned by root, 0755).
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

# Non-root user for security hardening
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser
USER appuser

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

