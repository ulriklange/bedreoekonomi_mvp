# Bedre Økonomi MVP

FastAPI API til Bedre Økonomi. Transaktioner gemmes i Databricks Lakebase Postgres.

## Krav

- Python 3.10 eller nyere
- Databricks Lakebase-projekt med en Postgres-rolle til appen

## Lokal opsætning

Opret en lokal `user.env` i projektets rodmappe med disse værdier:

```env
DB_HOST=din-lakebase-host
DB_NAME=databricks_postgres
DB_USER=forbrug_api
DB_PASSWORD=din-adgangskode
DB_SSLMODE=require
```

`user.env` indeholder en hemmelighed. Git ignorerer den; commit eller del den aldrig.

Åbn en terminal i VS Code fra projektets rodmappe, aktivér dit virtuelle miljø, og kør:

```powershell
python -m pip install -r requirements-local.txt
python -m uvicorn app.main:app --reload
```

Ved opstart opretter appen tabellen `transactions`, hvis den ikke findes.

Databaseforbindelsen ligger i `app/database.py`, Pydantic-modeller til datavalidering i `app/schemas.py`, SQL-operationer i `app/transactions_repository.py` og HTTP-ruterne i `app/main.py`.

- Health check: http://127.0.0.1:8000/health
- Interaktiv API-dokumentation: http://127.0.0.1:8000/docs
- Alternativ dokumentation: http://127.0.0.1:8000/redoc
- Første økonomioversigt: http://127.0.0.1:8000/

Den første webside leveres af FastAPI selv. Den viser faktiske indtægter, udgifter, netto og kategoriopdeling for indeværende eller tidligere måneder fra `GET /transactions/summary`. Vælges en fremtidig måned, bruger siden `GET /forecast/monthly` og viser et gennemsnit baseret på afsluttede måneder i indeværende dataår.

For indeværende måned viser dashboardet også et estimeret rådighedsbeløb: månedens netto til dato minus de registrerede faste betalinger, der forventes senere samme måned. Det er et budgetestimat, ikke kontosaldoen. Prognosen for fremtidige måneder vises separat og påvirker ikke rådighedsbeløbet; rådighedsbeløbskortet skjules ved visning af andre måneder.

Beløb gemmes med bankens fortegn: negative beløb er udgifter, positive beløb er indtægter. Månedsopsummeringen viser udgifter, indtægter og netto separat.

Brug `GET /categories` til at hente bankens underkategorier og `GET /category-hierarchy` til at hente underkategorier grupperet under deres hovedkategori. `POST /transactions` gemmer en transaktion ved at angive dens underkategori i feltet `category`; API'et sætter den tilhørende hovedkategori. Lakebase og transaktionssvar indeholder både `main_category` og `category`.

Importen omfatter bankens indtægtskategorier `Anden indtægt`, `Løn, dagpenge og pension`, `Offentlige ydelser` og `Indtægter (Andet)`. Ukategoriserede overførsler registreres også. Kontonavn og en hash-baseret kontoidentifikation følger med hver importeret postering; råt kontonummer gemmes ikke.

`GET /transactions/summary?year=2026&month=11` returnerer udgifter, indtægter og netto for én måned. `GET /transactions/history?from_date=2026-01-01&to_date=2026-11-12` returnerer månedlige summer for et datointerval og markerer delvise måneder. Løn i kategorien `Løn, dagpenge og pension`, hvis bogføringsdato falder på månedens sidste fem kalenderdage, henføres i rapporterne til den efterfølgende måned. Rå postering og bogføringsdato i Lakebase ændres ikke. I begge rapporter grupperes `main_categories` på hovedkategori med underkategorier indlejret. Hovedkategorien `Indgår ikke i budget og forbrug` returneres særskilt som `excluded_from_budget` og medregnes ikke i de samlede beløb. Kategorierne `Andet (Overførsel)` og `Ingen kategori (Overførsel)` gemmes som posteringer, men udelades fra rapporternes totaler. `GET /transactions` henter alle transaktioner, `GET /transactions?category=Dagligvarer` henter transaktioner i én underkategori, `GET /transactions/{id}` henter én transaktion, `PUT /transactions/{id}` retter en transaktion og `DELETE /transactions/{id}` sletter en transaktion. Data bliver i Lakebase efter genstart af appen.

## Første månedsprognose

`GET /forecast/monthly?forecast_year=2026&forecast_month=12&history_from=2024-01-01&history_to=2026-10-31` beregner først gennemsnittet for samme kalendermåned i de tidligere år, så fx et decemberforecast bygger på tidligere decembermåneder. Hvis historikken ikke indeholder den valgte kalendermåned, falder beregningen tilbage på gennemsnittet af hele historikperioden. I weboversigten bruges de seneste tre kalenderår frem til seneste afsluttede måned. Historikken skal bestå af mindst tre hele kalendermåneder. Første historikmåned udelades fra indtægtsgennemsnittet, da der kan mangle løn bogført sidst i måneden før historikperioden. Indtægter summeres først pr. rapportmåned på tværs af konti, og kun kategorierne `Offentlige ydelser` og `Løn, dagpenge og pension` indgår. Måneder uden posteringer tæller med som nul. Store enkeltudgifter kan udelades, hvis de ligger markant over kategorihistorien; hvis en underkategori har færre end fem udgifter, bruges hovedkategoriens udgifter som sammenligningsgrundlag. De udeladte poster returneres som `excluded_one_off_expenses` med beløbsgrænsen; de faktiske månedsrapporter og posteringer ændres ikke. Prognosen tager ikke højde for kendte fremtidige regninger.

`GET /forecast/upcoming-bills` leder i de seneste 365 dage efter mindst tre betalinger på samme konto og med samme modtagernavn, hvor alle intervaller er 25–35 dage. Mønstret skal også have en postering i indeværende eller foregående kalendermåned. Den viser et forventet beløb (gennemsnittet af de seneste tre beløb), forventet dato og betalingerne bag estimatet. Prognosevinduet slutter ved månedens sidste dag og er højst 30 dage langt; `days_ahead` kan sættes til 1–30, men forlænges aldrig ind i næste måned. Det er et mønsterestimat, ikke en bekræftelse på en kommende regning, og første version finder kun månedlige betalinger.

## Cloudflare-deploy

Cloudflare-versionen kører FastAPI direkte som en Python Worker. Den bruger ikke Docker eller Containers, og den lokale `user.env` kommer ikke med i deploymenten. Appen forbinder direkte til Lakebase via PostgreSQL/TLS med Worker-secrets. CSV-importen køres fortsat lokalt fra din egen computer.

Cloudflare Workers Builds fra GitHub kan deploye projektet sådan:

1. Forbind GitHub-repoet under **Workers & Pages → Create application**. Brug repoets rodmappe og Worker-navnet `bedre-oekonomi`.
2. Lad build-kommandoen være tom, og sæt deploy-kommandoen til `npm run deploy`. Scriptet installerer `uv` og bruger Pywrangler til at pakke Python-afhængighederne.
3. Under **Settings → Variables & Secrets** skal `DB_HOST`, `DB_NAME`, `DB_USER` og `DB_PASSWORD` være oprettet som **Secrets** med værdierne fra den lokale `user.env`. `DB_SSLMODE` er valgfri og falder som standard tilbage til `require`.
4. Slå **Protect this Worker behind Access → All traffic** til, og tillad kun de e-mailadresser, der må se budgettet.

Workerens `ASSETS`-binding serverer webfilerne fra `web/`. De eksisterende API-ruter og tabellen i Lakebase genbruges. Ved deployment udføres databaseskemaets oprettelse ikke automatisk; den kører fortsat ved lokal opstart, og den eksisterende Lakebase-tabel forudsættes allerede at være initialiseret.

PostgreSQL-forbindelsen bruger Cloudflares udgående TCP-sockets direkte. Hvis Lakebase kræver en fast IP-adresse eller afviser Workerens netværksforbindelse, kan vi skifte databasevejen til Hyperdrive; det kræver en Hyperdrive-konfiguration i Cloudflare. Hyperdrive giver også connection pooling, men er ikke nødvendigt for at fjerne Containers fra første deployment.

## Import af bankens CSV

CSV-filen læses lokalt. Importen bruger `Dato`, `Tekst`, `Beløb`, `Kontonummer`, `Kontonavn`, `Hovedkategori` og `Kategori`. Kontonavnet og en hash-baseret kontoidentifikation gemmes; råt kontonummer og saldo gemmes ikke. Start altid med en forhåndsvisning fra projektets rodmappe:

```powershell
python -m scripts.import_bank_csv "C:\Users\ulrik\Downloads\din-fil.csv" --preview
```

Når forhåndsvisningen melder, at alle rækker er gyldige, kan filen synkroniseres med `--apply`. Importen opretter et fingeraftryk ud fra kontonummer, dato, tekst, beløb og saldo, men råt kontonummer og saldo gemmes ikke. Første synkronisering matcher de eksisterende rækker fra den oprindelige import og tilføjer fingeraftryk og konto-oplysninger til dem. Senere synkroniseringer springer uændrede rækker over, tilføjer nye og opdaterer kontooplysninger og hoved- og underkategori, hvis banken har ændret kategoriseringen. Kategoriskift vises også i terminalen. En manuel kategorirettelse i appen bliver derfor overskrevet næste gang CSV'en synkroniseres med bankens kategori.

## Bankforbindelse med Enable Banking

Bankhentning køres lokalt. Værktøjet bruger kun kontooplysninger og kan ikke iværksætte betalinger. Det kræver samtykke hos banken. Tilgængelige konti og historik afhænger af banken. Den lokale nøgle må aldrig lægges i Git.

1. Deploy først siden med `/bank/callback`, `/privacy` og `/terms`. Enable Banking kan kræve offentligt tilgængelige privatlivs- og vilkårssider. Hvis nødvendigt, opret en særskilt Access-regel, der kun tillader disse to stier. Kontrollér at resten af appen og API'et stadig kræver login. Ret kontaktoplysninger på privatlivssiden efter behov.
2. Registrér Production i Enable Banking med returadressen `https://bedre-oekonomi.ulrikh87.workers.dev/bank/callback`. Gem den private PEM-nøgle uden for projektet. Aktivér appen ved at forbinde dine egne konti i kontrolpanelet.
3. Tilføj `ENABLE_BANKING_APP_ID` og `ENABLE_BANKING_KEY_FILE` (fuld sti til PEM-filen) i din lokale `user.env`. Installer de lokale krav med `python -m pip install -r requirements-local.txt`.
4. Kør `python -m scripts.sync_enable_banking authorize`. Godkend hos banken, og indsæt returadressen i den skjulte terminalprompt. Adressen indeholder en engangskode og må ikke deles. Cloudflare kan registrere URL'er i logs, så begræns logadgang og opbevaring.
5. Kør `python -m scripts.sync_enable_banking configure`. Navngiv hver konto som i CSV-importen og angiv kontonummeret i samme format som i CSV. Kun en hash af nummeret gemmes i konfigurationen.
6. Kør `python -m scripts.sync_enable_banking sync --from-date 2026-01-01` for forhåndsvisning. Tilføj `--apply` for at gemme. Datoen kan tilpasses. Bogførte posteringer uden stabil reference afvises. Mulige dubletter fra CSV springes over til manuel afstemning.

Kontodata og kategoriregler ligger som standard i `~/.bedre-oekonomi-bank/`. Ukendte posteringer får kategorien `Ingen kategori` og udelades fra budgettotalerne. For automatisk kategorisering kan `categories.json` i mappen indeholde en liste som `[{"contains":"NETTO","category":"Dagligvarer"}]`. Reglerne afprøves i rækkefølge. Gennemgå resultaterne før import.

### Daglig bankhentning i Cloudflare

Når Worker-koden er deployet, henter Cloudflare automatisk posteringer fra de valgte konti kl. 07, 12 og 15 dansk tid. Cron-tider i Cloudflare angives i UTC; konfigurationen indeholder derfor seks mulige kørsler og Worker’en springer over dem, der ikke svarer til de tre danske tidspunkter efter skift mellem sommer- og vintertid. Den bruger et rullende overlap på 30 dage og stabile bankreferencer for at undgå at importere samme postering igen.

Efter lokal `authorize`, `configure` og `select` køres kommandoen nedenfor for at sende app-id, PEM-nøgle og valgte konti direkte til Wrangler via stdin. Den skriver ikke hemmelighederne til en fil i projektet. Wrangler uploader dem som Worker-hemmeligheder og aktiverer en ny version:

```powershell
python -m scripts.sync_enable_banking worker-secrets
```

I webappen kan knappen **Hent posteringer fra netbanken** også starte samme import med det samme. API-ruten er beskyttet af Workerens eksisterende Cloudflare Access-login. Efter samtykket udløber, skal bankforbindelsen godkendes igen lokalt, og `worker-secrets` køres igen. Den daglige hentning kører først efter deployment af Worker-koden og opsætning af Cloudflare-hemmelighederne.

### AI med Databricks Genie

Chatten på forsiden bruger Databricks Genie til at besvare spørgsmål. Den ændrer ikke kategorier eller bankposteringer. Svar kan være forkerte, så kontrollér beløb mod oversigten.

1. Opret et Genie space/agent i Databricks og forbind det til de relevante data. Lakebase-tabeller er ikke nødvendigvis automatisk tilgængelige i Unity Catalog. Gør de nødvendige data tilgængelige som understøttede tabeller eller visninger, og kontrollér at de opdateres. Test spørgsmål direkte i Genie først.
2. Opret en service principal med OAuth M2M-hemmelighed. Giv den adgang til arbejdsområdet, CAN VIEW til Genie, CAN USE til SQL warehouse og kun de nødvendige USE CATALOG, USE SCHEMA og SELECT-rettigheder til data. Giv ingen skriverettigheder til økonomidata.
3. Find arbejdsområdets HTTPS-adresse og Genie space-id i Databricks. Tilføj følgende Worker-indstillinger i Cloudflare under Settings → Variables and Secrets. Brug Secret til klienthemmeligheden. Del aldrig hemmeligheder i chatten eller Git.

   - DATABRICKS_HOST, fx https://adb-123.4.azuredatabricks.net
   - DATABRICKS_CLIENT_ID
   - DATABRICKS_CLIENT_SECRET
   - DATABRICKS_GENIE_SPACE_ID
   - CF_ACCESS_TEAM_DOMAIN, fx mitteam.cloudflareaccess.com
   - CF_ACCESS_AUD, Application Audience (AUD) fra den Cloudflare Access-applikation, der beskytter webappen og /ai/genie/*

4. Kontrollér, at Access kræver login på både webappen og API'et. AI-ruterne kontrollerer Access-tokenet og afviser adgang uden opsætningen. Brug den samme Access-applikation og AUD til siden og AI-ruterne.
5. Udgiv fra projektmappen med kommandoen nedenfor. Åbn derefter “Spørg om din økonomi” og prøv et spørgsmål.

```powershell
.\.venv\Scripts\python.exe .\scripts\deploy_worker.py
```

Genie sender spørgsmål og relevante data til Databricks og kan bruge SQL warehouse-ressourcer. Alle brugere af denne chat anvender samme service principal og dens datatilgang. Begræns derfor Access til personer, der må se disse data. Samtalen vises kun i den åbne side, men Databricks kan gemme samtalehistorik. Resultattabeller viser højst 25 rækker. Se Databricks' dokumentation om Genie API og OAuth M2M for flere oplysninger.
