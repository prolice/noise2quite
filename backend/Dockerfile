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

# Non-root user for security hardening
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser
USER appuser

COPY --from=build /app/publish .

# Azure App Service sets PORT via the WEBSITES_PORT environment variable.
# Default: 8080 for non-root containers.
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080

ENTRYPOINT ["dotnet", "Noise2Quite.Api.dll"]

