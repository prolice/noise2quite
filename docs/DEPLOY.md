# Noise2Quite – Azure Deployment Guide

> **Shell:** All commands below are written for **Windows PowerShell**.  
> Open **Windows Terminal** or **PowerShell 5.1 / 7+** and run them from the
> root of the repository.

## Architecture ($0/month)

```
┌─────────────────────────────────────────────┐
│  Azure Static Web Apps (Free)               │
│  Angular SPA → noise2quite-web              │
│  URL: https://ashy-dune-0178fc103.1.azurestaticapps.net
└───────────────────┬─────────────────────────┘
                    │ HTTPS API calls
┌───────────────────▼─────────────────────────┐
│  Azure App Service F1 (Free)                │
│  .NET 10 API → noise2quite-api              │
│  URL: https://noise2quite-api.azurewebsites.net
└─────────────────────────────────────────────┘
```

### Monthly cost estimate

| Resource | SKU | Cost |
|---|---|---|
| Static Web Apps | Free | **$0/mo** |
| App Service Plan | F1 Free | **$0/mo** |
| App Service | F1 Free | **$0/mo** |
| Storage account (noise history) | Standard LRS, Table Storage | a few cents |
| **Total** | | **a few cents** |

> ⚠ **F1 limitation – no Always On:** The process sleeps after ~20 min of
> inactivity. Background services (traffic poller, METAR, noise ticker) pause
> while asleep. The GitHub Actions **keep-warm** cron job pings `/health` every
> 14 minutes between 06:00–22:00 UTC to prevent sleep during active hours.
> The nights are then not recorded: Lnight and Lden stay empty.
> If you need 24/7 background services, upgrade to **B1 (~$13/mo)**.

---

## Prerequisites

- [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) installed  
  (Bicep CLI is bundled with Azure CLI ≥ 2.20)
- An Azure subscription
- Your repo pushed to GitHub

---

## Step 1 – Log in to Azure

```powershell
az login
az account set --subscription "Azure Noise2Quite"
```

---

## Step 2 – Create a Resource Group

```powershell
az group create `
  --name noise2quite-rg `
  --location westeurope
```

> Use `northeurope` for a region closer to Belgium.

---

## Step 3 – Edit the parameters file

`infra/parameters.json` is already filled in with the following values:

| Parameter | Value |
|---|---|
| `entraTenantId` | `<REDACTED-TOKEN>` |
| `entraClientId` | `<REDACTED-TOKEN>` (noise2quite-api) |
| `entraAuthority` | `https://YOUR_TENANT.ciamlogin.com/<REDACTED-TOKEN>/v2.0` |
| `openSkyUser` | `<REDACTED-OPENSKY-CLIENT-ID>` |
| `openSkyPassword` | *(set in parameters.json)* |
| `initialAdminEmail` | E-mail of the first super administrator |
| `initialAdminPassword` | *(set in parameters.json)* – 12 characters at least |

The first super administrator is created at startup when none exists, signs in as `admin`, and has no
permission until the password is changed on the account page. Empty both values afterwards.

---

## Step 4 – Deploy the infrastructure

```powershell
az deployment group create `
  --resource-group noise2quite-rg `
  --template-file infra/main.bicep `
  --parameters @infra/parameters.json
```

This creates:
- `noise2quite-plan` – App Service Plan (Linux, F1 Free)
- `noise2quite-api`  – App Service (.NET 10)
- `noise2quite-web`  – Static Web App (Free)
- `n2q…`             – Storage account; the API opens it with its managed identity, so whoever deploys needs the right to assign roles
- the right for the API to read the past flights in the Cosmos DB account of `infra/tracks.bicep`, which must be deployed first, in the same tenant (`tracksAccount`, `tracksResourceGroup`, `tracksSubscriptionId`)
- the right for the API to write requests for the agent, in the container `requests` only (console of the night runs)

Note the outputs — you'll need them in later steps:
```
apiUrl      = https://noise2quite-api.azurewebsites.net
frontendUrl = https://ashy-dune-0178fc103.1.azurestaticapps.net
```

### Key of adsb.lol for the night agent (optional)

With it, the flights of a day are read just after midnight UTC instead of at 04:30. Ask for a free key at
https://www.adsb.lol/request, then give it to the agent without writing it anywhere else:

```bash
read -rs KEY && az functionapp config appsettings set --subscription "Azure Noise2Quite" -g noise2quite-tracks \
  -n <name of the agent> --settings Tracks__AdsbLolKey="$KEY" --output none; unset KEY
```

`infra/tracks.bicep` erases it when it is deployed without its parameter `adsbLolKey`.

---

## Step 5 – Update frontend environment

`frontend/src/environments/environment.production.ts` is already configured:

```typescript
export const environment = {
  production: true,
  apiBaseUrl: 'https://noise2quite-api.azurewebsites.net',
  auth: {
    tenantId:    '<REDACTED-TOKEN>',
    clientId:    '<REDACTED-TOKEN>',   // noise2quite-spa
    authority:   'https://YOUR_TENANT.ciamlogin.com/<REDACTED-TOKEN>/v2.0',
    redirectUri: 'https://ashy-dune-0178fc103.1.azurestaticapps.net',
    apiScope:    'api://<REDACTED-TOKEN>/access_as_user',
  },
};
```

Also update `backend/src/Noise2Quite.Api/appsettings.json` CORS:
```json
"Cors": {
  "AllowedOrigins": [
    "https://ashy-dune-0178fc103.1.azurestaticapps.net"
  ]
}
```

---

## Step 6 – Add GitHub Secrets

### Secret 1: Static Web App token
```powershell
az staticwebapp secrets list `
  --name noise2quite-web `
  --resource-group noise2quite-rg `
  --query "properties.apiKey" -o tsv
```
→ Add as **`AZURE_STATIC_WEB_APPS_API_TOKEN`**

> ✅ Already retrieved: `<REDACTED-TOKEN>`

### Secret 2: App Service publish profile
```powershell
# Save to a temp file
az webapp deployment list-publishing-profiles `
  --name noise2quite-api `
  --resource-group noise2quite-rg `
  --xml | Out-File "$env:TEMP\publish-profile.xml" -Encoding utf8

# Open to copy the content
notepad "$env:TEMP\publish-profile.xml"
```
→ Copy the entire XML content and add as **`AZURE_WEBAPP_PUBLISH_PROFILE`**

### Secret 3: Health URL (for keep-warm cron)
→ Add **`API_HEALTH_URL`** = `https://noise2quite-api.azurewebsites.net/health`

### Adding secrets via GitHub CLI (fastest)
```powershell
# Install gh CLI if needed
winget install GitHub.cli
gh auth login

# Secret 1
gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN `
  --body "<REDACTED-TOKEN>"

# Secret 2
gh secret set AZURE_WEBAPP_PUBLISH_PROFILE `
  --body (Get-Content "$env:TEMP\publish-profile.xml" -Raw)

# Secret 3
gh secret set API_HEALTH_URL `
  --body "https://noise2quite-api.azurewebsites.net/health"
```

---

## Step 7 – Push to `main`

```powershell
git add .
git commit -m "chore: add Azure deployment"
git push origin main
```

GitHub Actions will:
1. Build the Angular frontend → deploy to Static Web App
2. Build & publish the .NET backend → deploy to App Service
3. Run keep-warm pings every 14 minutes (06:00–22:00 UTC) via cron

> ✅ **Done** – pushed as commit `1efaf97` (configuration), `ea2a0ff` (re-trigger), `dae557d` (fix: dotnet restore/build path), `9043d23` (fix: Angular anyComponentStyle budget for map.component.scss).  
> Monitor the live run at: https://github.com/prolice/noise2quite/actions

---

## Step 8 – Verify

```powershell
# Check API health
Invoke-RestMethod https://noise2quite-api.azurewebsites.net/health

# Open the frontend in the default browser
Start-Process "https://ashy-dune-0178fc103.1.azurestaticapps.net"
```

> ✅ **Done** – API returns `Healthy` as of 2026-02-26.  
> 🌐 Frontend: https://ashy-dune-0178fc103.1.azurestaticapps.net  
> 🔧 Backend:  https://noise2quite-api.azurewebsites.net/health

---

## Accounts database

Accounts are in one SQLite file, `/home/data/noise2quite.db`, and uploaded overlays in
`/home/data/overlays`. Deployments only replace `/home/site/wwwroot`, so both survive them. They are
lost if the App Service itself is deleted, except for the daily copies below.

The schema is updated when the API starts. SQLite allows one instance only: do not scale out.

### Daily copies

`AccountsBackupService` saves one checked copy a day in the private container `accounts-backup` of the
storage account made by `infra/main.bicep`, for 30 days (and 7 more after a deletion). It starts with
the setting `AccountsBackup__ContainerUrl`, given by the same file. The uploaded overlays are not in it.
A failure is an error `[Backup]` in the logs. The copies are in the resource group of the site: deleting
that group deletes them too.

### Restore a copy

Everything done since the copy is lost. Your own account needs the role "Storage Blob Data Reader" on
the storage account (Owner is not enough to read the content).

```bash
RG=noise2quite-rg; APP=noise2quite-api; DAY=2026-12-30
STORE=$(az storage account list -g $RG --query "[?starts_with(name,'n2q')].name | [0]" -o tsv)

az storage blob list --account-name $STORE -c accounts-backup --auth-mode login --query "[].name" -o tsv
az storage blob download --account-name $STORE -c accounts-backup --auth-mode login \
  -n noise2quite-$DAY.db.gz -f restore.db.gz
gunzip restore.db.gz
sqlite3 restore.db "PRAGMA integrity_check; SELECT COUNT(*) FROM AspNetUsers;"   # ok, and the accounts

az webapp stop -g $RG -n $APP
KUDU=https://$APP.scm.azurewebsites.net/api/vfs/data
TOKEN=$(az account get-access-token --query accessToken -o tsv)
curl -fH "Authorization: Bearer $TOKEN" $KUDU/noise2quite.db -o before-restore.db   # keep the present one
curl -fH "Authorization: Bearer $TOKEN" -H "If-Match: *" -T restore.db $KUDU/noise2quite.db
az webapp start -g $RG -n $APP
```

If a file `noise2quite.db-journal` is beside the database, delete it before the start: it belongs to the
old one. These files hold personal data: delete them from your computer afterwards.

---

## Second step of the sign-in

Administrators must turn it on in My Account: until then the site gives them the map, not the administration.
Another administrator can turn it off for somebody who lost both phone and recovery codes (Admin, page of the user).

When the only administrator is locked out, whoever manages the App Service turns it off with a setting. The
password is still asked. Remove the setting at once, otherwise it works again at each start:

```bash
az webapp config appsettings set    -g noise2quite-rg -n noise2quite-api --settings TwoFactor__ResetFor=ADDRESS_OF_THE_ACCOUNT -o none
# sign in, turn the second step on again, then:
az webapp config appsettings delete -g noise2quite-rg -n noise2quite-api --setting-names TwoFactor__ResetFor
```

---

## Sign-in with Google, Facebook or X

Each button shows once its service has a client id in the settings of the API. Create the application at the
service, with this return address, then put its id and secret in the settings (not in the repository):

| Service | Where | Return address |
|---|---|---|
| Google | console.cloud.google.com, "OAuth client ID", type "Web application" | `https://noise2quite-api.azurewebsites.net/signin-google` |
| Facebook | developers.facebook.com, product "Facebook Login" | `https://noise2quite-api.azurewebsites.net/signin-facebook` |
| X | console.x.com, OAuth 2.0, "Request email from users" | `https://noise2quite-api.azurewebsites.net/signin-twitter` |

Settings: `ExternalAuth__Google__ClientId`, `ExternalAuth__Google__ClientSecret`, and the same with `Facebook` and
`Twitter`. Put them in `infra/parameters.json` too (`googleClientId`…): a deployment of `main.bicep` empties what
it does not know. Google and Facebook ask for the address of a page about privacy, Facebook also for one that says
how to have an account deleted: `https://noise2quite.be/privacy` for both. X is paid for by request.

---

## Updating app settings at runtime

```powershell
az webapp config appsettings set `
  --name noise2quite-api `
  --resource-group noise2quite-rg `
  --settings `
    "EntraId__TenantId=YOUR_TENANT_ID" `
    "OpenSky__Username=your-user" `
    "OpenSky__Password=your-pass"
```

---

## Upgrading to Always-On (B1)

If you need background services to run 24/7 without the keep-warm workaround:

```powershell
az appservice plan update `
  --name noise2quite-plan `
  --resource-group noise2quite-rg `
  --sku B1

az webapp update `
  --name noise2quite-api `
  --resource-group noise2quite-rg `
  --set siteConfig.alwaysOn=true
```

Cost: ~$13/month.

---

## Pausing the service (POC / cost saving)

> ⏸ **Currently paused** as of 2026-02-26.

### Stop (keeps all config, $0 while stopped on F1)

```powershell
# Stop the API – App Service F1 is free even when running, but this also
# prevents any background wakeups and keeps things clean.
az webapp stop `
  --name noise2quite-api `
  --resource-group noise2quite-rg
```

The Static Web App (frontend) has no running process — it serves static files
and costs $0 regardless, so no action needed there.

Also disable the keep-warm cron in `.github/workflows/deploy.yml` by commenting
out the `schedule:` block (already done).

### Resume

```powershell
# 1 – Start the API
az webapp start `
  --name noise2quite-api `
  --resource-group noise2quite-rg

# 2 – Confirm it's healthy (~30 s cold start on F1)
Invoke-RestMethod https://noise2quite-api.azurewebsites.net/health

# 3 – Open the frontend
Start-Process "https://ashy-dune-0178fc103.1.azurestaticapps.net"
```

Then re-enable the keep-warm cron in `.github/workflows/deploy.yml` by
uncommenting the `schedule:` block and pushing.

---

## Tearing down

```powershell
az group delete --name noise2quite-rg --yes --no-wait
```
