# eneo-knowledge — kort sammanfattning för produktägare

## Vad det är

En separat tjänst som tar hand om allt som har med kunskap att göra — webbcrawling, filuppladdningar, indexering och sökning. Eneo pratar med tjänsten via en tunn integration (5 endpoints) och en MCP-koppling. Idén: lyft ut den del av eneo som idag är skörast, dyrast att drifta och svårast att skala, så att assistenten istället _anropar_ kunskap som ett verktyg när den behöver den.

## Varför vi bör byta — fyra avgörande skäl

### 1. Crawlern slutar vara en driftbörda

Idag: en stor kommuncrawl låser en worker i flera timmar. Vi har byggt på lager av lösningar — feeder med leader election, heartbeats, timeouts, "stale job"-detektor, till och med en typo-detektor för miljövariabler eftersom drift fortsätter felstava dem. Ändå händer det att crawls fastnar utan spår i loggarna.

Nya tjänsten: BullMQ + Crawlee, ~14 gånger mindre kod, ingen Scrapy/Twisted-brygga, ingen feeder, inga heartbeats. Flera crawls kan köra parallellt. En lång crawl blockerar inte filuppladdningar — de ligger på en separat kö med egen worker.

**Konsekvens för PO:** nattliga schemalagda crawls slutar generera incidenter. Mindre on-call, snabbare leveranstakt på andra features.

### 2. Sökningen skalar förbi 50 000 chunks

Idag: vi har ingen vektorindex på `info_blob_chunks` (det går inte med hur kolumnen är typad). Varje sökning är en sekventiell scan. Det fungerar för små kunskapskällor men en helsajtcrawl av en kommun kan ge hundratusentals chunks — då blir varje fråga märkbart trög.

Nya tjänsten: HNSW-index per embeddingdimension. Sökningar på 100k+ chunks landar under 100 ms.

**Konsekvens för PO:** vi vågar släppa hela-sajten-crawl utan att assistentens svarstid kollapsar. Det är förmodligen den feature flest kommuner faktiskt vill ha.

### 3. En crawl räcker till många kunskapskällor

Idag: vill man ha en kunskapskälla för "skola" och en för "äldreomsorg" krävs två separata crawls av samma sajt. Dubbel kostnad, dubbel tid, två risker att en av dem fastnar.

Nya tjänsten: en crawl av `kommun.se`, många Collections med olika sökväg-scope (`/skola/*`, `/aldreomsorg/*`). Vid omcrawl jämförs innehållshash — oförändrade sidor hoppas över helt, ingen ny embedding-kostnad.

**Konsekvens för PO:** lägre LLM-leverantörsräkning på embeddings, snabbare iterationer när en kommun vill segmentera sin kunskap, och vi slutar betala för att indexera om samma sida flera gånger.

### 4. Assistenten anropar kunskap — den får den inte serverad

Idag: vid varje meddelande gör eneo en sökning i förväg och stoppar in resultatet i systemprompten. "Hej!" betalar för retrieval lika mycket som en konkret faktafråga. Assistenten kan inte söka om med bättre formulering om första försöket missar, kan inte be om en specifik källa, kan inte avstå när frågan inte behöver det.

Nya tjänsten: assistenten har `search_knowledge`, `get_document`, `list_sources` (och fler) som verktyg och bestämmer själv när och hur den vill söka. Den kan söka en gång, läsa, söka igen med skarpare termer, hämta fullt dokument när chunks räcker inte.

**Konsekvens för PO:** bättre och billigare grundade svar. Samma kunskapskälla blir återanvändbar — inte bara från eneo utan från Claude Desktop, Cursor eller vilken MCP-klient som helst. Det öppnar för kommunala scenarier vi inte ens skissat på än.

## Vad vi ger upp

- **En tjänst till att drifta** — extra Postgres, Redis och S3/MinIO. Hanterbart, men inte gratis.
- **Två stackar att underhålla** — eneo är Python, eneo-knowledge är TypeScript. Teamet behöver komfort i båda.
- **Befintliga integrationer (Confluence, SharePoint) följer inte med dag ett** — finns kunder som använder dem måste motsvarigheten byggas i nya tjänsten innan migrering.
- **Två autentiseringssystem** — ett admin-secret för eneo-knowledge, separata bearers per MCP-server. Dokumenterat och hanterbart, men inte en sak.

## Rekommendation

Migrera. Tre av de fyra skälen ovan blir _värre_ ju mer kunskap kommunen lägger in i eneo idag — och två av dem (crawler-driftbörda, sekventiell sökning) genererar redan incidenter. Det fjärde (verktygsanrop istället för prompt-injektion) är dessutom riktningen hela ekosystemet rör sig åt; ju längre vi väntar desto mer av eneos chattlogik kommer behöva skrivas om för att hänga med.

POC kan köras med _en_ delad eneo-knowledge-instans bakom flera eneo-tenants — eneo håller en admin-bearer och isolerar på sin sida via `knowledge_sources`. Det betyder att vi kan börja migrera kommuner en i taget utan att tvinga var och en att drifta egen tjänst direkt.
