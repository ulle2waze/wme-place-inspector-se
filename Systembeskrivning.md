# WPI – System- och processbeskrivning

Version 0.18.46 · uppdaterad 2026-12-26 · [Projektsidan](https://github.com/ulle2waze/wme-place-inspector-se)

## Syfte och omfattning

Dokumentet beskriver hur WPI 0.18.46 är uppbyggt, hur en granskning flödar från Start till import, vilka regler som styr flödet och varför. Det är skrivet för den som underhåller eller ändrar skriptet. Användare läser i stället [WPI – Användarmanual (beta)](Anvandarmanual.md).

WPI är ett Tampermonkey-skript i en enda fil, cirka 12 800 rader och 650 kB. Samma fil körs på tre webbplatser och tar där tre olika roller: waze.com/editor (WME), chatgpt.com och gemini.google.com. Många regler nedan bygger på mätningar i diagnostikloggar från hundratals körningar under 0.17.10–0.18.4. Mätvärdena står i avsnittet om mätresultat.

## Arkitektur

WPI består av en WME-flik som styr och två sorters arbetsflikar som gör AI-jobben. De samarbetar enbart genom Tampermonkeys delade lagring.

![WPI:s delar: en WME-flik, två sorters arbetsflikar och den delade lagringen](arkitektur.svg)

Heldragna pilar är läsning och skrivning i GM-lagringen. Streckade pilar betyder att WME öppnar en flik. Flikarna anropar aldrig varandra direkt.

- **Samma fil, tre roller.** I WME bygger skriptet panelen. I en ChatGPT- eller Gemini-flik som WPI öppnat, med `wpi_worker=1` och jobbets token i adressen, blir det arbetare för just det jobbet. Vanliga ChatGPT- och Gemini-flikar påverkas inte.
- **Kommunikation.** Jobb, status och svar skrivs som nycklar per jobbtoken, till exempel `wpi-gemini-<token>-status`. Lyssnare (`GM_addValueChangeListener`) väcker mottagaren direkt, och regelbunden kontroll fångar det som missas i dolda flikar.
- **Lås.** Gemini-flikarna delar ett Web Locks-lås, eftersom de ligger på samma webbplats.
- **Källor.** Google-texten läses från platsens service providers i WME, bara när redigeringspanelen visar fliken Allmänt (0.18.14). WPI byter till Allmänt när en ny plats markeras, med högst två klick inom 4 s (`wme-general-tab-missing` om fliken inte hittas). Fliken känns igen på rubrikerna External providers, Alternativa namn, Entrépunkter och Lås nivå. Före 0.18.14 kunde text med platsens namn från Mer info läsas som provider. Källsidor hämtas med Tampermonkeys nätverksanrop.
- **Servicesprofiler.** Standardservices per verksamhetstyp och kedja redigeras i ett delat Google-ark och synkas till `profiles/services-v2.json` i repot. WME-fliken hämtar filen från raw.githubusercontent.com, se avsnittet Servicesprofiler.
- **AI Gateway (valfri).** *Granska med AI* skickar frågan till en egen Cloudflare Worker i stället för till webbchattarna. Den används inte i det vanliga flödet.
- **Laddarrapporter (0.18.42).** *Rapportera laddare* skickar en rapport om fel laddare till en Apps Script-webbapp som hör till Google-arket *WPI – Charger reports* (hette *WPI – Laddarrapporter* före 0.18.44). Webbappen kan bara lägga till rader och visar aldrig arkets innehåll. Koden finns i `tools/WPI_Laddarrapporter.gs`. Webbappens adress står i skriptet (`WPI_CHARGER_REPORT_URL`), men arkets länk finns inte i repot.

## Granskningsflödet steg för steg

En granskning går från Start i WME, via en Gemini- och en ChatGPT-flik, tillbaka till WME:s jämförelsetabell. Stegen nedan gäller en plats med båda AI:erna och Gemini-flödet *En fråga*.

1. **Start.** Användaren klickar Start i kartöversikten eller GPT/✦ i panelen. Startkön tar platsen när den står först.
2. **Underlag.** WME väljer platsen, tar en ögonblicksbild av dess värden och väntar högst 5 s på texten från Google-länken under service providers. Frågan byggs av platsens fakta, Google-texten, platsens servicesprofil och JSON-mallen.
3. **Gemini-jobb.** WME skriver jobbet till GM-lagringen och ställer det i Gemini-kön. När kön släpper öppnas gemini.google.com i en bakgrundsflik med jobbets token i adressen.
4. **Gemini skickar.** Fliken tar skrivfältslåset, väntar om någon ChatGPT-flik startar, laddar om sidan om den väntat mer än 4 s, klickar på tillfällig chatt och bekräftar läget. Tar bekräftelsen 2 s eller mer laddas sidan om innan frågan fylls i. Sedan fyller den i frågan, kontrollerar texten, klickar Skicka och bekräftar att frågan i chatten är WPI:s. På Geminis nya chattsida syns frågan inte som `user-query`, och sändningen bekräftas i stället av att skrivfältet tömts. Frågan räknas som mottagen och låset släpps.
5. **GPT-jobb.** WME håller jobbet enligt GPT-startläget, tilldelar sedan en GPT-bana och öppnar eller återanvänder dess ChatGPT-flik. Fliken väntar tills sidan är klar, kontrollerar att användaren är inloggad, slår på och bekräftar tillfällig chatt, fyller i, kontrollerar och skickar. Frågan räknas som skickad när skrivfältet tömts och svaret börjat skrivas.
6. **Svaren.** Gemini-fliken väntar tills svarstexten varit oförändrad en tid, läser JSON-blocket, lagar det eller ställer en rättningsfråga, och skriver svaret till GM-lagringen. På Geminis nya chattsida letar fliken i stället efter svaret utanför `model-response`, se Geminis nya chattsida. Saknar svaret källor skriver fliken i stället statusen requeue: WME stänger fliken och ställer jobbet sist i Gemini-kön för ett nytt försök, en gång. ChatGPT-fliken läser svaret från ChatGPT:s eget svarsflöde eller från sidan.
7. **Import.** WME får svaren via lyssnare på GM-lagringen och regelbunden kontroll: var 500:e ms för GPT och var 1,5 s för Gemini. Svaret valideras, plats-ID kontrolleras och Geminis webbplatsförslag provas. Sedan visas jämförelsetabellen och rutorna blir gröna.
8. **Användaren.** Förslag förs in lokalt i WME med ✎ och sparas av användaren. När WPI ser att ändringarna sparats blir rutorna svarta. Kartöversiktens fältrutor ritas om när en plats ändras (wme-data-model-objects-changed) och efter varje inläggning från WPI. Saknar platsen adress helt används kartområdets län och land (getTopState, getTopCountry). Med Redigera blir hela WME-kolumnen redigerbar, och bara ändrade fält läggs in med → WME (wme-edit-applied). *Alla → WME* (före 0.18.15 *Lägg in alla*) hoppar över fält som användaren bockat ur; valen gäller den markerade platsen och nollställs vid platsbyte (0.18.6). Adressrader där en AI föreslår ett annat värde än WME, och en service provider vars gata eller husnummer skiljer sig från WME, visas ljusröda (0.18.7). Postorten jämförs inte, den nämns bara vid hovring. *Flytta plats* kan radera den gamla platsen: behörigheten kontrolleras med `hasPermissions` innan kopian skapas, och raderingen görs med `deleteVenue` efter kopian. Är den gamla platsen inte inläst centreras kartan på den och raderingen görs där (0.18.7). Listan *Granskade platser* innehåller alla platser som har ett GPT- eller Gemini-jobb eller ett sparat svar (GPT, Gemini eller Manuell) under sessionen, och visas när det finns en annan sådan plats än den markerade. Före 0.18.10 byggdes listan bara av GPT-jobben, så platser som granskats med Gemini saknades.

Om ett steg misslyckas stoppar jobbet med ett meddelande i stället för att gå vidare, se Krav och skydd.

## Köer och startregler

Tre köer och ett lås ser till att en Gemini-flik aldrig klickar samtidigt som en annan Gemini-flik eller medan en ChatGPT-sida startar. Allt annat får ske parallellt, till exempel att AI:erna skriver sina svar.

**Startkön (WME).** Varje klick på Start i kartöversikten läggs i kön direkt. Kön startar en plats i taget: väljer platsen i WME, väntar högst 5 s på Google-texten från service providers, bygger frågan, skapar Gemini-jobbet och sedan GPT-jobbet. Tiden i kartöversikten räknas från klicket. Båda jobben byggs från samma inläsning av platsen, utan extra omritning av panelen (0.18.4). Klickar användaren på en plats under tiden sparas valet och genomförs när kön är klar (map-select-deferred, map-select-resumed). Ett Start-klick medan det valet genomförs får en egen körning efteråt, så att två val aldrig sker samtidigt.

**Bakgrundsstart (0.18.19).** Har användaren själv en annan plats vald startar kön platsen utan att välja den: frågan byggs av WME:s data för platsen (`aiContextForVenue`), utan att `current` ändras. Google-texten kommer bara med om den finns i providercachen från en tidigare visning. Panelens laddardata och Officiell butikssida används inte, eftersom de gäller användarens plats. Den plats som kön själv senast valde (`mapQueueSelectedId`) räknas inte som användarens medan kön eller en omgång pågår. Logghändelse `map-start-background` (med Google-läget).

**Granska alla (0.18.18).** Kartöversikten har en kryssruta per rad (urbockning gäller tills WME laddas om) och knappen Granska alla. En omgång tar de ikryssade raderna i listans ordning, högst 20, utom platser som redan har ett svar eller granskas. Omgången matar startkön en plats i taget när `mapReviewBlock` inte längre säger att alla platser är upptagna, så att samma gräns gäller som vid Start (5 per tjänst). Platser som inte längre är inlästa hoppas över. Användningsgräns, utloggning eller en Gemini som inte tar emot klick stoppar omgången (`stopMapBatchFor`). Logghändelser: `map-batch-started`, `map-batch-done`, `map-batch-stopped` (med suffix `-gpt` eller `-gemini` vid gräns), `map-batch-skipped` och `map-batch-unqueued`.

**Filterraden (0.18.16–0.18.17).** Datumfiltret har tre lägen, alla, äldre än och senaste, med 1–365 dagar. Den tidigare kryssrutan Dölj redigerade (`hideRecent`) blir äldre än, och `hideRecent` sparas också för äldre versioner. Filterraden har egna stilregler med `!important`, eftersom WME:s CSS gjorde label fetstil med marginal och gav select större text.

**Kartöversiktens markering, storlek och hovring (0.18.30–0.18.33).** Den plats som är vald i WME markeras i listan (`data-map-selected`, gul bakgrund och blå vänsterkant) och rullas fram inom tabellen (`highlightMapSelection`). Laddcellerna har ingen egen bakgrund, så att markeringen täcker hela raden. Handtagen på höger kant, nederkant och hörnet ändrar storleken (`enableMapStatusResize`). Bredden stannar vid tabellens naturliga bredd (`mapStatusMaxWidth`), så att kolumnen Plats inte dras ut. Höjden kan bara minskas, och den valda raden hålls synlig ner till en enda rad. Storleken sparas i `wpi-map-status-size-v1`, och en höjd sparas bara om den är mindre än den naturliga. Dubbelklick återställer. Hovring över en rad ritar en orange ring runt platsen i kartlagret `wpi-map-status-hover`.

**Laddstationer (0.18.26–0.18.45).** En plats är en laddstation när kategorin är `CHARGING_STATION` (`venueIsChargingStation`). Före 0.18.27 letade WPI efter kategorinamnet Laddstation, men WME visar Laddningsstation, så laddfälten användes aldrig. Laddfälten läses så här:

- **Network, Kostnad, Betalsätt, Access type:** panelen först, eftersom WPI använder samma etiketter när förslag förs in. Saknar panelen fältet används `sdk.DataModel.Venues.ChargingStation` (`chargingSdkData`). SDK:ns koder översätts till panelens etiketter. Betalsätt som saknar känd etikett lärs in från panelen när både panelen och SDK visar ett enda betalsätt, och sparas med panelens kostnadsval i `wpi-charging-ui-v1`.
- **Tillåtna värden (0.18.39).** `allowedNetworks`, `allowedCosts` och `allowedPaymentMethods` i frågan läses bara från respektive WME-kontroll, även i dess shadow DOM, utan att någon lista öppnas: nätverkslistan, kostnadsväljarens tre val och betalsättens valda kort plus listval som motsvarar ett känt betalsätt (`chargingAllowedNetworksLive`, `chargingAllowedCostsLive`, `chargingAllowedPaymentsLive`). Den tidigare sökningen gick upp till fem nivåer från alla element vars text började med etiketten och kunde få med listval från hela panelen. De sparades som inlärda betalsätt, och varje laddstationsfråga i bakgrunden blev cirka 4 400 tecken längre. Inlärda listor rensas när de läses (`cleanChargingUiStore`): bara kända betalsätt och kostnader behålls, och den rensade versionen sparas. Frågan har dessutom tak: högst 120 nätverk, 6 kostnader och 12 betalsätt (`chargingPromptData`).
- **Rapport om fel laddare (0.18.42–0.18.44).** Laddarnas antal, typ och effekt går ofta inte att ändra i WME, eftersom laddare från Waze feed är låsta. *Rapportera laddare* under positionskontrollen öppnar ett formulär (`chargerReportBlock`). Rättelsen fylls i från en AI-kolumn med förslag på Laddare, eller från WME, med en rad per laddartyp (antal, kontakttyp, kW). Källan fylls i med AI:ns länkar för laddarna. Formuläret kräver en https-länk eller en kommentar. *Skicka* gör ett POST-anrop med JSON som `text/plain` via `GM_xmlhttpRequest` (`@connect script.google.com` och `script.googleusercontent.com`). *Kopiera rad* ger en tabbseparerad rad i arkets kolumnordning. Rapporten innehåller rapportörens WME-namn, plats-ID och namn, adress, nätverk, skapare, WME:s laddare, rättelse, källor och kommentar. Flera laddartyper står i samma cell, till exempel *4 × CCS2 · 300 kW, 2 × Type 2 - Mennekes · 22 kW*. Arket är på engelska (0.18.44). Rapportens JSON har kvar WPI:s svenska värden, och webbappen översätter dem. *Kopiera rad* och förhandsvisningen *Blir i arket* översätter på samma sätt (`CHARGER_REPORT_ORIGINS`, `chargerReportSheetText`): skaparen blir Waze feed, Editor eller Unknown, *Typ 1/2* blir *Type 1/2* och status blir New.
- **Webbappen (0.18.43–0.18.46).** `doPost` kontrollerar formatet (rapportör, plats-ID, längder, högst fem https-källor, källa eller kommentar). Den lägger till raden i fliken Reports med tid, WME-länk och status New, översätter skaparen (Redigerare → Editor, Okänd → Unknown) och kontakttyperna (Typ → Type), och sätter apostrof före text som börjar med = + - @. Högst 30 rapporter per redigerare och 300 totalt per dag, räknat bara för tillagda rader. Statusarna är New, Reported och Fixed. En plats med status New eller Reported får ingen ny rad, och svaret anger den befintliga raden. Ett skriptlås förhindrar samtidiga skrivningar. `@OnlyCurrentDoc` begränsar behörigheten till arket. Webbappen körs som arkets ägare med åtkomst för alla. Adressen är publik, så formatkontrollen och gränserna är det enda skyddet mot skräprader. Från webbappens version 3 (22 december) blir varje källa en egen klickbar länk i cellen (`linkSources_`, `SpreadsheetApp.newRichTextValue`), eftersom arket bara gör en ensam adress klickbar.
- **Operatörens webbplats (0.18.45).** `chargingOperatorSites` listar de 57 nätverken i WME:s Network-lista (lästa i WME:s övningsläge 22 december, *Non-networked* undantaget) med operatörens webbplats för laddning, en sida med stationer eller karta där en sådan finns, och alias för platsnamn. 36 nätverk har en webbplats som kontrollerades med webbsökning samma dag. 21 saknar egen webbplats för laddning (små operatörer, installatörer och betalappar) och får bara namnet. `chargingOperatorFor` tar operatören från WME:s Network (skiftlägesokänsligt). Är Network tomt eller *Non-networked* används platsnamnet, där det längsta namn eller alias som står som eget ord vinner (*Pair Recharge* före *Recharge*). Ett nätverk som inte finns i listan skickas med sitt namn. `chargingOperatorRule` lägger en rad direkt efter regeln för Network i frågan: operatörens webbplats, en riktad sökning (`site:` med ort) och att operatörens sida ska vara källa för Chargers, Kostnad och Betalsätt, med laddkartor bara när operatörens webbplats saknar uppgiften. Gemini-frågans inledning söker då först på operatörens webbplats. Laddstationer utan känd operatör och andra platser får samma fråga som i 0.18.44. Loggen: `request-created` och `gemini-request-created` får `chargingOperator` (varifrån, om nätverket finns i listan, antal webbplatser, och namnet bara för okända nätverk). När ett svar läses in loggar `charging-operator-source` om laddarnas källa och svarets övriga källor ligger på operatörens domän, bara ja/nej och antal (`chargingOperatorHost`). Listan finns också som Excel-fil för granskning.
- **Gemini-frågan (0.18.40).** Gemini får den fullständiga laddstationsfrågan med två skillnader (`geminiChargingPrompt`): den börjar med en kort sökuppgift för namn och ort, och exemplet *Webbsökning kunde inte genomföras.* för `summary` är borttaget. ChatGPT-frågan och Gemini-frågan för andra platser är oförändrade.
- **Location in venue och laddarna:** finns inte i SDK. De läses från panelen eller ur WME:s äldre datamodell, `W.model.venues` och kategoriattributet `CHARGING_STATION` (`chargingModelData`). Där letas fält vars namn liknar location in venue, laddare, kontakt och effekt.
- **Bakgrund och Granska alla:** `chargingDataForVenue` bygger laddfälten utan panel. Fält som inte gick att läsa listas i `chargingStation.notRead`, och frågan får då en regel om att inte jämföra dem med WME. Samma lista används för den valda platsen, till exempel när fliken med laddarna inte har öppnats.
- **Kartöversikten:** finns det laddstationer i listan får tabellen kolumnerna Skapad, Läge, Nätverk, Kostnad, Betalsätt, Åtkomst, Laddare, Position och Dubblett (`MAP_CHARGING_COLUMNS`). En grå ruta betyder att fältet inte kan läsas. Skapad räknas inte när kompletta rader döljs, och Position och Dubblett bara när de är gula eller röda. Adressrutan räknar också orten, för alla platser.
- **Skaparen:** `chargingOrigin` läser `modificationData.createdBy` från SDK. Är det ett användar-id slås namnet upp i `W.model.users`. Skaparen räknas som Waze feed när namnet innehåller ordet feed, eller när WME visat att laddarnas data är importerad från en extern källa. Feed-kontot heter *evcs feed 1* och har användar-id 1778360296 (sett i WME 20 december). WME läser bara in användarnamn för vissa platser, så från 0.18.36 känns kontot också igen på id:t (`WAZE_FEED_USER_IDS`). Före det blev feed-stationer ofta *Okänd* i kartöversikten.
- **Spara laddfält (0.18.35).** WME:s formulär för laddstationer saknar sedan december 2026 egna klasser på kontrollerna, och fältet heter *Location in place*. Kontrollerna hittas via etiketten i `#edit-panel` (`chargingUiControl`), med de äldre klasserna som reserv. Skrivvägarna är verifierade i WME:s övningsläge den 20 december: Location in place är en `wz-textarea` vars värde WME läser först vid blur, så WPI sätter värdet och skickar `focusout`. Network och Betalningssätt är `wz-autocomplete` med `getItems('')` (lista med `{id,text}`) och `selectItem(item)`. Kostnad är en `wz-select` där WPI klickar på `wz-option` med koden. Varje skrivning kontrolleras i SDK eller datamodellen, inte i formuläret. Network väljs på exakt namn, annars en entydig delträff. Betalsätt läggs bara till och tas aldrig bort, och etiketter på svenska och engelska översätts till WME:s koder. Före 0.18.35 saknades funktionerna för Network, Kostnad och Betalsätt helt (`setChargingNetwork`, `setChargingCost`, `addPaymentMethods`), liksom `setCustomElementText`. Kontrollerna finns kvar i alla flikar, så Spara alla behöver inte byta flik.
- **Position (0.18.36).** `chargingPositionFor` jämför stationens punkt (eller ytans mittpunkt) med adressens husnummer i WME. Adressens gata letas bland inlästa segment med samma gatunamn och ort (`sdk.DataModel.Segments`, `Streets`, `Cities`), och husnumren hämtas med `sdk.DataModel.HouseNumbers.fetchHouseNumbers` och sparas 5 minuter per segment. Finns inte husnumret mäts avståndet till närmaste punkt på gatan. Under 75 m är grönt, 75–250 m gult, över 250 m rött. Föreslår AI:n en annan adress (AV eller SA för Gatunamn, Husnummer eller Ort) kontrolleras även den. Beräkningarna körs en i taget och sparas per plats med en nyckel av läge och adress (`chargingPositionCached`). Panelen ritas bara om när resultatet gäller den valda platsen.
- **Dubbletter (0.18.36).** `chargingDuplicates` letar andra laddstationer inom 50 m bland de inlästa. Feed mot en station som inte är feed ger röd *trolig dubblett*, andra par gul *möjlig dubblett*.
- **Kartlagret.** *Visa på kartan* ritar i lagret `wpi-charging-position`, med stilregler per markeringstyp: station (orange ring), streckad linje, adressens punkt (blå) och dubbletter (röda ringar). Lagret läggs på z-index 10000, eftersom WME:s husnummer- och platsmarkörer ligger kring 6200 och annars täcker markeringarna. Kartan zoomas till alla punkter, och markeringarna tas bort när valet byts.

**Gemini-kön (WME).** Högst 5 Gemini-jobb samtidigt. Bara en Gemini-flik i taget får vara öppen utan att dess fråga är mottagen. Nästa flik öppnas först när föregående fråga är mottagen (`reviewAcceptedAt`). En flik som hängt sig släpper kön efter 60 s. Ett jobb vars svar saknade källor ställs sist i kön, så att övriga platser inte väntar på omförsöket.

**Skrivfältslåset (Gemini-flikarna).** Web Locks-låset `wpi-gemini-composer-v1` tas före klicket på tillfällig chatt och släpps när frågan är mottagen. Under tiden publicerar fliken `composerBusyAt` i sin status, så att WME inte startar någon ChatGPT-flik.

**GPT-banorna (WME).** Högst 5 ChatGPT-flikar per WME-flik. Flikarna återanvänds mellan jobb och stängs med *Avsluta GPT-sessioner*. WME stoppar ett GPT-jobb som inte gett ett komplett svar inom 10 minuter från att frågan skickades (`review.sentAt`, från ChatGPT-flikens första status *sent*). Före sändningen räknas från att fliken öppnades (`launchedAt`). Före 0.18.46 räknades från att granskningen skapades, så väntan på Gemini (median 41 s, som mest 9 min i loggarna) åt av tiden. Stängs en ChatGPT-flik innan svaret kommit stoppas jobbet efter 3 s.

**Tidigt stopp i ChatGPT-fliken (0.18.46).** Svarsslingan (`waitForAnswer`) stoppar när chatten visar ett fel (`chatgptErrorShown`: vanliga fraser på engelska och svenska i senaste svaret, i `role="alert"` och i element med felklasser, aldrig i användarens egen fråga), med *ChatGPT visade ett felmeddelande i chatten.* Den stoppar också när varken svar eller pågående svar (stoppknappen) har synts på 60 s (`WPI_CHATGPT_STALL_MS`), med *ChatGPT slutade utan att ge något svar.* Så länge ChatGPT skriver väntar WPI upp till 10 minuter. Underlag: av 54 svar i 0.18.30–0.18.41 kom hälften inom 34 s och nio av tio inom 4,5 min, men fyra kompletta svar tog 6,5–8,5 min. Alla 426 sändningar bekräftades med pågående svar, och de 54 svar som väntade på synlig flik kom inom 13 s efter att skrivandet slutat.

**Byt AI vid fel (0.18.46).** Granskas en plats bara med en tjänst och den misslyckas, eller ger ett svagt svar, ställs platsen i startkön för den andra tjänsten (`queueAiFallback`). Misslyckas betyder att granskningen avslutas med fel (`finishChatgptReview` respektive `clearGeminiReview` med `error`), inte att användaren avbryter. Svagt (`aiWeakAnswerReason`) betyder att sökningen misslyckades (Geminis flagga eller sammanfattningen enligt `geminiSaysSearchFailed`), att svaret saknar källor (för Gemini efter det andra försöket) eller att inget fält är ÖVERENSSTÄMMER, AVVIKER eller SAKNAS I WME. Svaga svar kontrolleras när svaret kommer, inte vid importen, eftersom svar i bakgrunden importeras först när platsen väljs. Bytet sker en gång per plats och session, och inte om den andra tjänsten redan granskar, har granskat eller står i kö för platsen. Inklistrad text har sin egen regel (0.18.4). Vid full kapacitet väntar bytet i högst 15 minuter (`pumpAiFallbacks`, i Geminis 1,5-sekundersvarv). Bytet startar i bakgrunden och väljer inte om platsen i WME, utom när användaren redan har den vald. Kryssrutan *Byt AI vid fel* i kartöversikten (`wpi-ai-fallback-v1`) är på som standard och gäller också starter från panelen. Kontrollerna är inkapslade så att ett fel i dem aldrig stoppar mottagningen av ett svar eller Geminis varv.

**GPT-startlägen.** Avgör när ett GPT-jobb släpps (`geminiChatBusy`). Ett jobb som hållits i 5 minuter släpps alltid.

| Läge | GPT för en plats släpps när | Nästa Gemini-flik öppnas när |
| --- | --- | --- |
| efter Geminis fråga (standard) | alla Gemini-jobb har fått sina frågor mottagna | föregående fråga är mottagen |
| plats för plats | den egna platsens Gemini-fråga är mottagen och ingen Gemini-flik klickar | föregående fråga är mottagen och ingen ChatGPT-flik startar |
| efter Geminis svar | alla Gemini-svar är klara | föregående fråga är mottagen |

I *plats för plats* släpps GPT-jobbet innan nästa Gemini-flik öppnas (`releaseEligibleGpt`), och WME försöker öppna nästa Gemini-flik var 500:e ms tills ChatGPT-fliken har skickat.

**Gemini väntar på ChatGPT.** Varje WME-flik publicerar hur många av dess ChatGPT-flikar som startat men inte skickat sin fråga, i en egen nyckel `wpi-gpt-starting-v1:<flikens id>`. Gemini summerar räknare som uppdaterats de senaste 20 s och väntar med sina klick så länge summan är större än noll, högst 45 s.

**Uppmätta tider med fem platser**, startade inom 6–10 s:

| Läge | Första platsen klar | Därefter | Alla klara |
| --- | --- | --- | --- |
| efter Geminis fråga | 1:14–1:42 (alla nästan samtidigt) | – | 1:27–1:44 |
| plats för plats | 35–40 s | en plats var 21–26 s | 2:03–2:09 |

En ensam plats tar 29–35 s i alla lägen. I *plats för plats* tar varje steg cirka 23 s: Gemini-fliken öppnas och skickar på cirka 6,5 s, och ChatGPT behöver cirka 16 s från start till skickad fråga.

## Krav och skydd

Två krav får aldrig brytas: tillfällig chatt ska vara bekräftad innan en fråga skickas, och varje svar ska kontrolleras mot rätt plats-ID. Övriga skydd finns för att granskningen ska gå fram eller stoppa tydligt i stället för att hänga.

| Skydd | Hur det fungerar | Diagnoshändelse |
| --- | --- | --- |
| Tillfällig chatt alltid | Valet att stänga av tillfälliga chattar och den äldre direktfrågan till Gemini är borttagna (0.17.31). | – |
| Bekräftad tillfällig chatt | Gemini: ett enda klick, sedan bekräftelse via knappens läge eller sidans välkomsttext inom 8 s. Välkomsttexten godtas på svenska och engelska: texten om att chattarna inte visas i historiken plus rubriken, lagringstiden eller texten om AI-träning. Gemini bytte till engelsk text med ny lydelse den 10 december 2026, vilket stoppade alla Gemini-granskningar tills 0.18.9 (`temporary-text-2026-12` i simuleringen). Från 0.18.13 räknas även knappens etikett *Inaktivera tillfällig chatt* (krysset) som bekräftelse. I en vanlig chatt heter knappen *Aktivera tillfällig chatt* (prickad ring med penna), och den räknas aldrig. `gemini-temporary-confirmed` loggar vilken signal som bekräftade läget och knappens etikett. Kontrolleras igen direkt före första sändningen. Saknas bekräftelse skickas ingen fråga. | `gemini-temporary-confirmed`, `gemini-temporary-unconfirmed` |
| Läget före följd- och rättningsfrågor | Loggas men spärrar ännu inte, tills loggarna visar att kontrollen är pålitlig mitt i ett samtal. | `gemini-temporary-recheck` |
| Rätt plats-ID | Svaret måste innehålla platsens ID. Annars importeras det inte. | – |
| Frågan som syns är WPI:s | Efter sändning jämförs frågan i chatten med den skickade texten. Avviker den används svaret inte. | `gemini-send-confirmed` |
| Nyladdad sida före klicket | En Gemini-flik som väntat mer än 4 s sedan skriptet startade laddar om sidan före klicket på tillfällig chatt, högst två gånger. Kontrolleras både vid jobbets start och direkt före klicket. | `gemini-fresh-reload` |
| Ett klick i taget | Skrivfältslåset mellan Gemini-flikar. Saknar webbläsaren Web Locks stoppar Gemini med ett besked. | `gemini-composer-lock` |
| Ingen ChatGPT-start under Geminis klick | GPT-startlägena och Geminis väntan på räknarna, se Köer och startregler. | `gemini-waited-for-gpt`, `gpt-released-after-gemini` |
| Stopp vid ignorerade klick | Tre ignorerade klick i rad stoppar alla Gemini-jobb som inte skickat sin fråga, med ett rött besked. | `gemini-clicks-ignored`, `gemini-stopped-unresponsive` |
| Utloggad ChatGPT | Syns ”Logga in” och ingen knapp för tillfällig chatt i 3 s stoppas alla GPT-jobb som inte skickats, med ett rött besked. Inget nytt försök. | `chatgpt-logged-out` |
| Inga dubbla sändningar | Kan en sändning inte bekräftas skickas den inte igen automatiskt. Gemini laddar bara om sidan och försöker igen när frågan bevisligen inte syns i chatten, högst två gånger. För chattens första fråga sker det direkt. För senare frågor i samma chatt görs först två försök där: ny ifyllnad och Enter. | `gemini-send-unconfirmed`, `gemini-send-restart` |
| Tidsgränser | GPT stoppas efter 10 minuter utan svar från att frågan skickades, och efter 60 s utan svar och utan pågående svar eller direkt vid ett fel i chatten (0.18.46). Ett hållet GPT-jobb släpps efter 5 minuter. | `review-time-limit`, `chatgpt-stalled`, `chatgpt-error-shown` |
| Byt AI vid fel | Den andra tjänsten tar över en gång per plats, bara när en tjänst används (0.18.46). | `ai-weak-answer`, `ai-fallback-queued`, `ai-fallback-started`, `ai-fallback-skipped` |
| Långsam tillfällig chatt | Tar bekräftelsen av Geminis tillfälliga chatt 2 s eller mer laddas sidan om innan frågan fylls i, inom samma gräns på två omladdningar (0.18.3). | `gemini-fresh-reload` med reason slow-temporary |
| Svar utan källor | Första svaret utan källor: fliken stängs och jobbet ställs sist i Gemini-kön för ett nytt försök i en ny tillfällig chatt (0.18.2). Ett andra svar utan källor importeras med en röd varning (0.18.1). Skriver Gemini själv i `summary` att webbsökningen inte gick (`geminiSaysSearchFailed`) görs inget nytt försök, och svaret importeras med eget besked (0.18.37). | `gemini-no-sources` (med `searchFailed`), `gemini-requeued` |
| Gemini klar innan svaret tas | På den nya sidan tas ett svar först när Gemini slutat arbeta: gamla stopptecken eller en stoppknapp i ny stil (`newPageGenerating`). Hänger tecknet kvar räcker 20 s stillhet. Finns flera svar på sidan vinner det med flest källor (0.18.38). Ett svar utan källor tas tidigast 10 s efter frågan, och direkt om Gemini skriver att sökningen inte gick (0.18.39; 30 s i 0.18.38). | `gemini-answer-fallback` |
| Oanvändbart svar på den nya sidan | Ett eget svar (rätt plats-ID, minst en kontrollrad) som inte går att importera och legat stilla i 10 s avslutar granskningen med felorsaken, i stället för att vänta ut 4 minuter (0.18.34). | `gemini-fallback-rejected` |
| Användningsgräns | Ser en AI-flik ett meddelande om nådd gräns stoppas den AI:ns jobb som inte skickats, med ett rött besked. Den andra AI:n fortsätter (0.18.1). | `gemini-usage-limit`, `chatgpt-usage-limit`, `gemini-stopped-usage-limit`, `gpt-stopped-usage-limit` |
| Stängd ChatGPT-flik | En ChatGPT-flik som stängs innan svaret kommit stoppar jobbet efter 3 s med ett rött besked. Ett svar som hunnit sparas används som vanligt (0.18.3). | `gpt-tab-closed` |
| Officiell butikssida | En adress utan https:// får det tillagt, och http blir https. En adress utan domän stoppar Gemini-starten med ett rött besked (0.18.1). | – |
| Laddarrapporter | Rapporten kräver rättelse, en https-källa eller en kommentar och ett WME-namn innan den skickas. Webbappen kontrollerar formatet igen, har gränser per redigerare och dag och lägger inte till en rad för en plats som redan har en öppen rapport (0.18.42–0.18.44). | `charger-report-sent`, `charger-report-failed` |
| Servicesprofiler som inte går att hämta | WPI använder den sparade kopian, eller den som är inbyggd i skriptet. En hämtad fil med fel format används inte (0.18.6). | `profiles-loaded`, `profiles-failed` |

## Servicesprofiler

Servicesprofilerna anger vilka services som normalt alltid finns för en verksamhetstyp eller kedja. De styr både AI-frågan, WPI:s påfyllning av förslag och den gula Services-rutan i kartöversikten (0.18.6).

**Källa och synk.** Profilerna redigeras i Google-arket *WPI – Standardservices per verksamhetstyp* på utvecklarens Drive, delat med testarna. Länken står inte i repot. Fliken Verksamhetstyper har kolumnerna Verksamhetstyp, WME-kategorier, Namnmönster, en kolumn per WME-service och Kommentar. Fliken Kedjor har Kedja, Namnmönster, Verksamhetstyp, servicekolumnerna och Kommentar. Värdena är Alltid, Ofta eller tomt. Vid en synk exporteras arket som .xlsx och `tools/sync_profiles.py` skriver `profiles/services-v2.json`. Den äldre `profiles/services.json` (format 1) uppdateras inte längre och ligger kvar för 0.18.11 och äldre, som matchar kedjor som delsträng. Skriptet stoppar utan att skriva något vid okända värden, okända WME-kategorier (kontrolleras mot kategoritabellen i WPI) eller fel kolumnrubriker, och pekar ut cellen. Filen pushas till main. En synk kräver ingen ny skriptversion och skapar ingen release, eftersom arbetsflödet bara reagerar på skriptet och releasetexterna.

**Format.** `{"format":2,"synced":"…","types":[…],"chains":[…]}`. Varje rad har namn, mönster, `always` och `often` som WME:s service-id (till exempel `CREDIT_CARDS`) och en kommentar. Typerna har dessutom `categories`, och kedjorna `type` (texten i arket) och `typeNames` (kända verksamhetstyper). WPI 0.18.12 och senare läser format 1 och 2.

**Hämtning.** WME-fliken hämtar filen när WPI startar, med 15 s tidsgräns, och sparar den i GM-lagringen (`wpi-service-profiles-v2`). En sparad kopia yngre än ett dygn används utan ny hämtning. Varje version av skriptet har en inbyggd kopia av filen som den såg ut vid releasen. En sparad kopia används bara om den är synkad senare än den inbyggda, och en hämtad fil används alltid om formatet stämmer. *Avancerat och felsökning → Servicesprofiler* visar antal typer och kedjor, synkdatum och källa, och *Hämta nu* hämtar direkt.

**Matchning.** Namn och mönster jämförs utan versaler, diakritiska tecken och apostrofer. En kedja går först. Från 0.18.12 måste kedjans mönster finnas som hela ord i namnet, och har kedjan verksamhetstyper måste platsen ha någon av deras kategorier. Därefter en verksamhetstyp som har en av platsens kategorier och vars namnmönster finns i namnet. Träffar flera typers mönster vinner det längsta, vid lika längd arkets ordning. En typ utan kategorier matchas bara på namn, till exempel Systembolaget. Sist en typ utan mönster som har en av platsens kategorier, i arkets ordning.

**Användning.** Bara Alltid används i dagsläget; Ofta följer med i filen men skickas inte till AI:n.
- *Frågan:* profilens Alltid-services och kommentar ersätter de tidigare hårdkodade reglerna om Betalkort, Toalett och vårdmottagningar. Från 0.18.7 ska AI:n bara föreslå services som en källa visar och skriva i förklaringen om något talar emot profilen. Förslag utan källa visas inte för platser med profil. Platser utan profil får de tidigare reglerna.
- *Påfyllning:* saknas en Alltid-service i både WME och AI:ns visade förslag lägger WPI till den. Förslaget har tre delar: WME:s services, AI:ns källbelagda tillägg i källans färg och profilens tillägg på en egen rad i grått med plustecken. ↔ jämför bara WME:s och AI:ns delar (`aiText`). Services som AI:n bara gissade på utan källa fylls på från profilen. Det görs inte om AI:n nämnt servicen i sin förklaring till Services utan att föreslå den, inte för Betalkort när förklaringen säger att kort inte tas, och inte i kolumnen Manuell. AI:ns förslag ändras eller tas aldrig bort.
- *Kartöversikten och granskningen:* Services blir gul när en Alltid-service saknas i WME, och den lokala granskningen får fyndet *saknar enligt profil*. Tomma Services flaggas även för kategorier som tidigare inte räknades som kundbesöksverksamhet, om profilen har Alltid-services.

## Svarsformat och validering

AI:n svarar med ett kompakt JSON-objekt som WPI expanderar, lagar om det går och annars rättar med en ny fråga i samma chatt. Ett svar som inte klarar valideringen importeras aldrig.

**Format.** Frågan ber om schemat `wpi-ai-0.7`. WPI accepterar `wpi-ai-0.5`–`0.7` och expanderar allt till `wpi-ai-0.5` innan importen. Från 0.18.37 rättar `parseWpiJson` stavningsvarianter av schemanamnet, till exempel `wpi-ai-07`, `wpi-ai-0,7` och `WPI-AI-0.7` (`normalizeWpiSchemaVersion`). Gemini skrev `wpi-ai-07` i tio laddstationssvar den 20 december.

- `placeId` och `placeName` identifierar platsen.
- `sources` är en lista med källor som raderna hänvisar till med nummer.
- `checks` har en rad per fält: fältnamn, statuskod, föreslaget värde, förklaring och käll-ID. Fälten är Namn, Kategori, Gatunamn, Husnummer, Ort, Beskrivning, Webbplats, Telefon, Services och Öppettider, plus Verksamhetsstatus.
- Statuskoderna är OK (överensstämmer), AV (avviker), SA (saknas i WME), OV (kan inte verifieras) och MK (manuell kontroll).
- Fyra avsnitt i fast ordning: `verifiedOpeningHours`, `categorySuggestion`, `descriptionSuggestion` och `openingHoursNote`, vart och ett som `[värde, [käll-ID]]`.

**Validering vid expansion.** Varje kontrollrad måste ha rätt form, känd statuskod och giltiga käll-ID. Från 0.18.34 godtas en lista i stället för text i förklaringen (och i förslaget i det långa formatet): `[]` blir tom text och en lista med textbitar slås ihop. Gemini skrev `["Kategori","OK","",[],[]]` för Flygets.se den 20 december. Kategori, beskrivning och anteckning om öppettider utan källa tas bort i stället för att importeras. Verifierade öppettider utan egna käll-ID får öppettidsradens källor. Saknar raden också källa tas öppettiderna bort, och raden blir KAN INTE VERIFIERAS om den hade ett förslag (0.18.41). Före 0.18.41 underkändes hela svaret. Gemini lämnade käll-ID tomt för öppettiderna i tre laddstationssvar med källor den 21 december. Öppettider förs aldrig in i WME utan källa. Underkänns en rad loggas dess form, med text maskerad (`gemini-json-error-shape`). Från 0.18.11 slås dubblerade rader för samma fält ihop i stället för att svaret underkänns: Services får alla föreslagna services, andra fält det första förslaget, och vid olika förslag MANUELL KONTROLL med det andra förslaget i förklaringen (`duplicate-check-merged`, med fält och antal rader). ChatGPT gav dubblerade rader (rad 10) för Burger King och DiStra den 11 december, troligen två Services-rader, och ChatGPT-arbetaren skickar ingen rättningsfråga. Frågan ber nu om en enda Services-rad.

**Lokal lagning (`parseWpiJson`).** Körs bara på JSON-blocket och bara när `JSON.parse` misslyckas. Lagningen loggas (`gemini-json-repaired`, med insatta fältnamn).

| Fel som Gemini gör | Lagning |
| --- | --- |
| Ogiltiga escape-tecken | Escape-tecknet tas bort |
| Kommatecken före `}` eller `]` | Tas bort |
| Fältnamn utan citattecken på översta nivån | Citattecken sätts in |
| `[` före ett fältnamn, ibland med en extra `]` efter värdet | Båda tas bort |
| Utelämnat fältnamn efter öppettiderna | Nästa namn i den fasta ordningen sätts in, bara om det saknas i svaret |
| Ensamt citattecken i stället för tom förklaring, före en lista med käll-ID | `""` sätts in |

**Rättningsfråga.** Går svaret varken att läsa eller laga skickar Gemini en rättningsfråga i samma tillfälliga chatt, med felet beskrivet, och väntar högst 60 s på ett nytt svar. En rättning kostar 10–15 s.

**Geminis nya chattsida (0.18.22–0.18.25).** Den 16 december 2026 omkring 12:40 bytte Gemini chattsida. Tre saker slutade fungera, och rättades så här:

- **Skrivfältet.** Texten syns inte direkt efter `insertText`. `fillEditorVerified` väntar upp till 1,5 s på texten, provar sedan inklistring (`ClipboardEvent` med text/plain) och sist `textContent`. Ett nej från `execCommand` eller en inklistring som ingen tar emot ger bara 0,2 s väntan. Byter Gemini ut skrivfältet laddas fliken om, som förut (`gemini-editor-replaced`). Logghändelse `gemini-editor-text-differs` med `attempts`, `waitedMs` och `pasteHandled`.
- **Frågor och svar.** Sidan saknar `user-query` och `model-response`. Hittar fliken inget svar där letar den varje sekund efter WPI-JSON utanför skrivfältet: i `pre` och `code`, i `textContent` runt textnoder med platsens ID och i sidans `innerText`. Ur texten tas varje balanserat objekt som börjar med `{"schemaVersion"`. Bara ett svar som `readAnswer` godkänner helt, med rätt plats-ID och fullständiga kontrollrader, används. Frågans egen JSON-mall har tomma kontrollrader och underkänns alltid. Från 0.18.38 jämförs alla godkända svar på sidan, och flest källor vinner, vid lika det senare. Svaret ska ha varit oförändrat i 3 s medan Gemini inte arbetar, eller 20 s om stopptecknet hänger kvar. Ett svar utan källor tas tidigast 10 s efter frågan, och direkt om Gemini skriver att sökningen inte gick (0.18.39; 30 s i 0.18.38). Före 0.18.38 togs svaret efter 2–3 s även medan Gemini arbetade (undantaget för dolda flikar), och fliken stängdes. Gemini visar ibland först ett utkast utan sökning och skriver sedan ett svar med källor, som då gick förlorat.
- **JSON-trädet.** Gemini visar ett giltigt JSON-kodblock som ett träd med knapparna *Tree* och *Kod*. Trädet innehåller ingen JSON-text. Fliken klickar då på *Kod*, bara på en Kod-knapp bredvid en Tree-knapp och aldrig om Kod redan är vald, högst tre gånger med 4 s mellanrum (`gemini-json-code-view`).

Händelsen `gemini-chat-structure` loggas efter 15 s utan svar och vid tidsgränsen, och `gemini-answer-fallback` när svaret hittats. Båda innehåller bara element- och klassnamn (siffror maskade), antal och längder, aldrig fråge- eller sidtext. De ska användas för att senare läsa svaren med Geminis nya elementnamn.

**Kontroller vid import.** Svaret måste ha rätt plats-ID. Alla källadresser passerar `safeUrl` och måste vara https till en publik adress. Ett nytt webbplatsförslag från Gemini hämtas och underkänns om sidan är en felsida eller omdirigeras till en annan sida (`gemini-website-check-passed`, `-failed`).

**Manuell import.** Ligger direkt efter Flytta plats (0.18.7). WPI-JSON importeras direkt. *Rensa* tömmer bara textrutan och kolumnen Manuell, och *Kopiera WPI-frågan* kopierar frågan för en annan AI-tjänst. Annan text skickas som ett eget Gemini-jobb (`purpose: pasted-text`) med en fråga som förbjuder webbsökning (`pastedTextPrompt`). Svaret kontrolleras som vanligt och läggs i kolumnen Manuell. Arbetsfliken frågar inte om när ett sådant svar saknar källor, och jobbet syns inte i kartöversikten. Har Gemini nått sin användningsgräns, nu eller under de senaste tre timmarna, tolkar ChatGPT texten i stället.

## Mätresultat som styr konstruktionen

De viktigaste reglerna i WPI bygger på mätningar, inte på antaganden. Två tidigare slutsatser visade sig vara fel när fler loggar analyserades, så en regel som ser onödig ut ska kontrolleras mot loggarna innan den tas bort.

**Geminis klick på tillfällig chatt kräver en nyladdad sida.** Tiden räknas från att skriptet startade i fliken till klicket.

| Tid till klicket | Lyckade klick |
| --- | --- |
| under 3 s | 132 av 132 |
| 3–6 s | 14 av 16 |
| 6–10 s | 1 av 6 |
| 10 s eller mer | 0 av 38 |

**Övriga mätresultat**

| Observation | Mätvärde | Följd i koden |
| --- | --- | --- |
| Geminis klick på Skicka när en ChatGPT-sida laddat de senaste 8 s | 6 av 13 missades, mot 2 av 194 annars | Gemini och ChatGPT startar aldrig samtidigt. Läget ”samtidigt” provades i 0.17.21 och 0.17.27 och fick Gemini att haverera båda gångerna. |
| Klick på tillfällig chatt inom 4 s medan ChatGPT-sidor laddade | 11 av 11 lyckades | ChatGPT stör inte klicket på tillfällig chatt, bara Skicka. |
| Flera Gemini-flikar klickade på tillfällig chatt samtidigt | 2 av 8 bekräftades (0.17.12) | Skrivfältslåset tas före klicket. |
| Ett andra klick på tillfällig chatt | hjälpte 0 av 15 gånger | Bara ett klick, sedan omladdning. |
| Timers i dolda flikar | 3–14 s försenade under belastning, WME-fliken upp till 11 s | Räknare räknas som aktuella i 20 s. |
| ChatGPT-sidan blir användbar | cirka 8 s efter att fliken öppnats | Tiden går inte att påverka från WPI. |
| Fem ChatGPT-flikar startade samtidigt | frågan skickad efter 32–39 s i stället för cirka 15 s, svaren 19–22 s i stället för 10–14 s | Skäl till läget plats för plats. |
| Geminis upptaget-indikator (`aria-busy`) | fastnar i dolda flikar | Svaret bedöms klart när texten varit oförändrad en tid. |
| Geminis nya chattsida, 16 december 2026 | Skrivfältet tomt direkt efter ifyllnad i alla 26 försök; frågor och svar utan `user-query` och `model-response`; giltig JSON visad som träd | Väntan och inklistring i skrivfältet, läsning utanför `model-response` och klick på Kod (0.18.22–0.18.25). |
| En fråga i stället för två till Gemini | 10–15 s snabbare per plats, jämförbar kvalitet | Gemini-flödet ”En fråga” är standard sedan 0.17.21. |
| Bekräftelse av Geminis tillfälliga chatt på 2 s eller mer | 7 av 9 klick på Skicka missades, mot 1 av 131 vid snabbare bekräftelse (0.17.10–0.18.2). Första körningen med 0.18.3: 4 omladdningar, alla 13 frågor gick fram på första klicket. | Sidan laddas om före ifyllnaden (0.18.3). |
| Ny ifyllnad och Enter efter ett missat Skicka | lyckades 0 av 8 gånger, medan omladdning lyckades 7 av 7 | Chattens första fråga laddas om direkt (0.18.3). |
| Gemini svarar utan källor | ungefär hälften av svaren 2–3 december; ett nytt försök i ny chatt gav källor i 3 av 5 fall; 1 av 43 första försök 4 december | Ett nytt försök, sedan röd varning (0.18.1). |
| Gemini-svar för laddstationer 20 december | 14 av 16 utan källor och med *Webbsökning kunde inte genomföras*; nästan alla togs efter 3 s stillhet, alltså medan Gemini arbetade; ett nytt försök gav källor 0 av 7 gånger | Inget nytt försök när Gemini säger att sökningen inte gick (0.18.37); svaret tas först när Gemini är klar (0.18.38). |
| Gemini ändrar sitt svar, 21 december (0.18.38) | i alla nio jobb ett enda svar cirka 5 s efter frågan, `sawGenerating` false och `versions` 1; 30 s väntan gav inga fler källor | Väntan på svar utan källor kortad till 10 s, ingen väntan när Gemini säger att sökningen inte gick (0.18.39). |
| Laddstationsfrågor i bakgrunden, 20–21 december | cirka 20 000 tecken i stället för 15 500; det sparade lagret hade 339 inlärda "betalsätt" (4 488 tecken), rensat till 3 | Tillåtna värden bara från respektive kontroll, rensning och tak (0.18.39). Frågans längd påverkade inte sökningen. |
| Gemini och exemplet *Webbsökning kunde inte genomföras*, 20–21 december | 13 av 20 laddstationsjobb gav just den meningen och 17 OV utan att söka, medan ChatGPT hittade 4–9 källor för samma platser; exemplet fanns bara i laddstationsfrågan | Exemplet borttaget och en sökuppgift först i Gemini-frågan för laddstationer (0.18.40). Med 0.18.41: källor för 6 av 6 stationer, varav en i andra försöket, och ingen misslyckad sökning. |
| Laddstationers läge mot husnumret i WME, övningsläget i Stockholm 20 december | 4–64 m för de fem stationer som hade husnummer; tre feed-stationer hade en redigerarskapad station 13, 31 och 46 m bort, medan feed-stationer i olika garage låg minst 73 m isär | Gränserna 75 och 250 m för position och 50 m för dubbletter (0.18.36). |
| Omförsök på plats i samma Gemini-flik | blockerade Gemini-kön i upp till 3 minuter (0.18.1) | Omförsöket ställs sist i kön i en ny flik (0.18.2). |

De två slutsatser som fick rättas: i 0.17.22 trodde vi att varje ChatGPT-start stör Gemini, och i 0.17.26 att en annan Gemini-sida som laddar gör det. I båda fallen hade Gemini-flikarna egentligen stått och väntat för länge före klicket.

## Diagnostik

Alla flikar loggar tidsatta händelser till en gemensam logg, och *Kopiera AI-logg* exporterar de 3 000 senaste som text. Det är den loggen som alla analyser i det här dokumentet bygger på.

- **Skrivning:** `wpiDiag(händelse, data, jobbtoken)` i varje flik. Varje händelse får tid, källa (WME, ChatGPT eller Gemini), flikens id, version, synlighet och fokus.
- **Lagring:** en ström per flik i GM-lagringen under `wpi-gpt-diagnostics-v1:`, högst 800 händelser för WME-fliken och 300 per arbetsflik. Rensningen behåller 60 strömmar, jobbflikar först och högst 10 inaktiva, och tar bort strömmar äldre än 7 dagar.
- **Fördröjda timers:** WME loggar när dess timer kommit mer än 7 s för sent medan någon granskning pågår (`wme-timer`), arbetsflikarna när den kommit mer än 12 s för sent (`worker-timer`).
- **Integritet:** loggen innehåller platsnamn, plats-ID, adresser och källadresser, men inte frågornas eller svarens text. När ett JSON-svar underkänns loggas bara formen, med bokstäver ersatta av `a` och siffror av `9`.
- **Övriga exporter** under Diagnostik: adressdiagnostik, frågejämförelse (korta utdrag från högst åtta jobb där frågetexten avvek) och Gemini-testdata.

Viktiga händelser att leta efter i en logg: `map-start-queued`, `gemini-tab-opened` (med kötid), `gpt-released-after-gemini` (med hålltid), `temporary-chat-click`, `gemini-temporary-confirmed`, `gemini-send-confirmed`, `send-confirmed`, `gemini-answer-ready`, `answer-source`, `gemini-fresh-reload`, `gemini-json-repaired` och `gemini-correction-sent`.

Sedan 0.18.1–0.18.3 även `gemini-no-sources`, `gemini-requeued`, `gemini-usage-limit`, `chatgpt-usage-limit`, `gpt-tab-closed` och `address-base-fallback`.

Från 0.18.4 även `map-start-read` (inläsningstid per plats), `map-select-deferred`, `map-select-resumed`, `wme-edit-opened`, `wme-edit-applied`, `pasted-text-start` och `pasted-text-fallback-gpt`.

Från 0.18.6 även `profiles-loaded` (antal typer och kedjor, synkdatum) och `profiles-failed` (orsak och vilken kopia som används). Från 0.18.7 även `move-old-deleted` och `move-old-delete-failed`. Från 0.18.9 innehåller `gemini-temporary-unconfirmed` även `enRetention` och `training`. Från 0.18.11 även `duplicate-check-merged`. Från 0.18.13 innehåller `gemini-temporary-confirmed` även `signal` (button, heading eller welcome) och `labels`, och `gemini-temporary-unconfirmed` även `labels`. Från 0.18.14 även `wme-general-tab-missing` och `wme-general-tab-error`. Från 0.18.20–0.18.25 även `gemini-editor-text-differs`, `gemini-editor-replaced`, `gemini-chat-structure`, `gemini-answer-fallback` och `gemini-json-code-view`. Från 0.18.26–0.18.29 även `charging-sdk`, `charging-read` (varifrån varje laddfält lästes), `charging-model` (datamodellens fältnamn, inga värden) och `charging-origin` (skaparens typ, inget namn). Från 0.18.34 även `gemini-fallback-rejected` (felorsakens början och hur länge svaret legat stilla). Från 0.18.36 även `charging-position-map` (referens, antal dubbletter, avstånd), `charging-position-map-error`, `charging-position-layer-error` och `charging-position-hn-error`. Från 0.18.37 innehåller `gemini-no-sources` även `searchFailed`. Från 0.18.38 innehåller `gemini-answer-fallback` även `sinceSendMs`, `generating`, `sawGenerating` (om Gemini arbetade medan WPI väntade), `versions` (antal olika svar som setts), `candidates`, `sources` och `indicators`. Från 0.18.39 även `charging-ui-cleaned` (antal inlärda betalsätt och kostnader före och efter rensningen, och lagrets storlek), och `request-created` och `gemini-request-created` innehåller för laddstationer `chargingLists` med antalet nätverk, kostnader och betalsätt i frågan. Bara antal loggas, aldrig värdena. Från 0.18.42 även `charger-report-opened` (antal AI-källor, varifrån rättelsen fylldes i, antal rader), `charger-report-sent` (ok, radnummer, tid, antal rader och källor, eller början av webbappens felbesked), `charger-report-failed` (felets början och tid) och `charger-report-copied`. Inga texter ur rapporten loggas.

Från 0.18.45 innehåller `request-created` och `gemini-request-created` även `chargingOperator`, och `charging-operator-source` loggar om svarets källor ligger på operatörens domän. Från 0.18.46 även `chatgpt-stalled` (tid utan svar, om svaret hade börjat, om fliken var dold), `chatgpt-error-shown` (den träffade frasen), `ai-weak-answer` (tjänst och orsak), `ai-fallback-queued` (från, till och orsak), `ai-fallback-started`, `ai-fallback-skipped` och `map-start-queued` med `fallback`. `review-time-limit` innehåller även `from` (sent, launched eller created).

## Test och kvalitetssäkring

Varje version provas först automatiskt mot föregående version och sedan på riktigt med fem standardplatser i WME. Simulatorerna kan inte återskapa Geminis och ChatGPT:s verkliga tidsbeteende, så den riktiga körningen och dess logg avgör.

**Automatiska tester** (körs med Node och jsdom, utanför webbläsaren):

| Test | Vad det provar |
| --- | --- |
| `gemini-sim.js` + `loop.sh` | Gemini-arbetaren mot en simulerad Gemini-sida i 67 scenarier, varav tre med Geminis välkomsttext för tillfällig chatt (ny engelsk, äldre svensk och bara rubriken), två med knappens nya etiketter (krysset, och ett klick som inte tas emot) och arton med Geminis nya chattsida (skrivfält som visar texten sent, bara tar emot inklistring, inte tar emot något, formaterar om eller kortar texten; svar i kodblock, som text, som dolda textbitar, som JSON-träd med och utan markerat läge, med fel plats-ID, med lista som förklaring, med ogiltig statuskod, med felstavat schemanamn, utan sökning, och som utkast utan sökning följt av ett svar med källor i fyra varianter): missade klick, tillfällig chatt som inte slås på, trasig JSON, rättningsfrågor, väntan på GPT, långsam sida och omladdningar |
| `wme-smoke.js` | Att panelen laddas i WME utan fel |
| `wme-check.js` | Gemini-köns regler för när nästa flik får öppnas |
| `wme-hold-check.js` | Startkön, GPT-startlägena och räknarna per WME-flik |
| `map-queue-check.js`, `cell-check.js`, `alert-check.js` | Rutornas färger, tabellens celler och röda meddelanden |
| `json-repair-check.js` | Lokal JSON-lagning och kontrollradernas validering |
| `prompt-check.js`, `google-hint-check.js`, `google-context-check.js`, `srcid-check.js` | Frågornas innehåll, jämfört med föregående version |
| `chatgpt-temp-check.js`, `chatgpt-loggedout-check.js`, `chatgpt-unready-check.js` | ChatGPT-arbetaren: tillfällig chatt, utloggning och sidor som inte är klara |
| `prune-check.js` | Rensningen av diagnostikloggen |
| `v181-check.js`, `v182-check.js`, `v183-check.js` | Ändringarna i respektive version: användningsgräns, svar utan källor och omförsök sist i kön, kartöversiktens uppdatering och Dölj kompletta, stängd GPT-flik, adress utan län och loggens storlek |
| `v184-check.js` | Startkön med uppskjutet platsval, redigering av hela WME-kolumnen och tolkning av inklistrad text |
| `v185-check.js` | Öppettider med ensiffrig timme (7:00) godtas i granskningen och kartöversikten |
| `v186-check.js` | Servicesprofiler i WME-läge: hämtning, fråga, påfyllning, gul ruta, kryssrutor vid Lägg in alla och utfällbar beskrivning |
| `v187-check.js` | Ljusröda adressrader och service providers med annan adress än WME |
| `v187-services-check.js` | Services i tre delar, ↔ på AI:ns egna fynd, Manuell import efter Flytta plats och Rensa som bara rör kolumnen Manuell |
| `v187-move-check.js` | Flytta plats med radering: behörighet före kopian, radering när den gamla platsen inte är inläst och misslyckad radering |
| `v1810-check.js` | Granskade platser: Gemini-platser kommer med, listan visas när en annan granskad plats finns och valet visar platsens svar igen |
| `v1811-check.js` | Dubblerade kontrollrader: Services slås ihop, olika telefonförslag ger manuell kontroll, loggen visar sammanslagningen |
| `v1812-check.js` | Profilmatchning i format 2: kedjor på hela ord och kategori, längsta namnmönstret, bageri |
| `v1814-check.js` | Fliken Allmänt öppnas vid platsbyte, providertexten läses bara därifrån |
| `v1815-check.js` | Knapptexterna → WME, Alla → WME och Valda (n) → WME, med hela texten vid hovring |
| `v1816-check.js` | Datumfiltret alla, äldre än och senaste, dagarna 1–365, sparad inställning och övergång från Dölj redigerade |
| `v1818-check.js` | Granska alla: kryssrutor, högst 5 samtidiga och nästa när en blir klar, högst 20 per omgång, Stoppa och Båda |
| `v1819-check.js` | Bakgrundsstart: vald plats står kvar vid Start och Granska alla, rätt fråga per plats, ingen Officiell butikssida från den valda platsen |
| `v1826-check.js`–`v1829-check.js` | Laddstationer: igenkänning på kategorins id, laddfält från panel, SDK och datamodell, bakgrundsfrågor med fält som inte lästs, kartöversiktens laddkolumner, orten i adressrutan och skaparen. Även utan laddstations-SDK |
| `v1830-check.js`, `v1833-check.js` | Kartöversikten: markerad rad, storleksändring med gränser och sparad storlek, hovring som markerar platsen på kartan |
| `v1834-check.js` | Förklaring som lista godtas (Flygets.se-svaret), och ett oanvändbart Gemini-svar avslutar granskningen efter 10 s |
| `v1835-check.js` | Spara laddfält i WME:s nya formulär: Location in place via blur, Network och Betalsätt via getItems/selectItem, Kostnad via wz-option, äldre klasser som reserv, och att alla anropade skrivfunktioner finns |
| `v1836-check.js` | Position mot husnummer och gata, AI-adressen, dubbletter, feed-kontots id, Visa på kartan och kartöversiktens kolumner Position och Dubblett |
| `v1837-check.js`, `v1838-check.js` | Felstavat schemanamn, Geminis besked om att sökningen inte gick, väntan tills Gemini är klar och val av bästa svaret |
| `v1839-check.js`, `v1839-prompt-check.js` | Tillåtna värden från WME:s kontroller (även shadow DOM), rensning av förorenat lager som loggas en gång och inte skrivs om, taket i frågan, `chargingLists` i loggen och 10 s väntan |
| `v1842-check.js` | Rapportera laddare med och utan webbappens adress: förifylld rättelse och källa, Fyll i från, rader som läggs till och tas bort, kontroll före sändning, rapportens innehåll, webbappens svar (rad, dubblett, nätverksfel), Kopiera rad och att fokus behålls vid omritning |
| `v1844-check.js` | Som `v1842-check.js`, med arket på engelska: knappens text, förhandsvisningen med *Type 2* och *Kopiera rad* med Waze feed, Type 2 och status New |
| `gas-check.js` | Webbappen `tools/WPI_Laddarrapporter.gs` med attrapper av Googles tjänster: giltig rad, kolumnordning, dubblett, ny rapport efter Fixed, formatfel, formelskydd, gränsen per redigerare, engelska värden i arket (Editor, Type 2, Reported som öppen) och en klickbar länk per källa |
| `v1845-check.js` | Operatörens webbplats i frågan: alla 57 nätverk i WME:s lista finns, regeln efter Network, `site:` med ort, operatör från platsnamnet (längsta alias, hela ord), okända nätverk, Gemini-inledningen, oförändrade frågor utan operatör och för andra platser, loggen och domänkontrollen |
| `v1845-ui-check.js` | Som `v1844-check.js`, plus `charging-operator-source` efter import: källa på annan domän (nej) och på operatörens domän (ja), utan adresser i loggen |
| `v1846-worker-check.js` | ChatGPT-flikens svarsslinga med simulerad tid: stopp 60 s efter att svaret slutat utan text, felmeddelande på engelska och svenska, långt svar (7 min) tas emot, felord i användarens fråga stoppar inte, svar 13 s och 58 s efter att skrivandet slutat tas emot |
| `v1846-fallback-check.js` | Byt AI vid fel med attrapper för kön: regler för svaga svar, byte efter fel och svagt svar, en gång per plats, ingen byte när den andra tjänsten redan använts, för inklistrad text eller när inställningen är av, väntan vid full kapacitet och spärrar, samt att anropen och tidsgränsen sitter rätt i skriptet |
| `v1841-check.js` | Gemini-frågan för laddstationer (sökuppgift först, inget exempel om misslyckad sökning, resten oförändrat) och verifierade öppettider utan käll-ID, jämfört med 0.18.39 |
| `profile-check.js` | Profilmatchning, saknade Alltid-services, frågeregeln och valet mellan inbyggd kopia, sparad kopia och hämtad fil |
| `wme-edit-smoke.js`, `wme-pasted-smoke.js` | WPI i WME-läge med en SDK-attrapp: redigering och inläggning, samt manuell import av fritext till kolumnen Manuell |

**Regression.** Alla simulatorscenarier körs mot både ny och föregående version, och utfallen jämförs. Varje skillnad ska vara avsiktlig och förklarad.

**Odefinierade namn.** Från 0.18.35 körs ESLint med regeln `no-undef` på skriptet. Fyra skrivfunktioner för laddstationer och två hjälpfunktioner saknades i flera versioner utan att något test märkte det. ESLint hittar dock inte en annan fälla: Gemini-delen av skriptet (rad cirka 460–2260) körs innan resten av skriptet når sina `const`-definitioner. En hjälpfunktion som Gemini-delen använder måste därför vara en funktionsdeklaration eller definieras före Gemini-delen. Den första versionen av 0.18.37 föll på detta i simulatorn.

**Riktig körning.** De fem standardplatserna (ICA, Kemtvätt, MatHem, Mystältet och Kouzina) körs i WME med det läge som ändrats. Loggen analyseras med skript som läser AI-loggen och räknar tider, köer och utfall per klick.

Testerna och analysskripten finns ännu bara i utvecklingsmiljön och bör läggas i samma repo som skriptet.

## Versions- och releaseprocess

Varje ändring som lämnas ut får ett nytt versionsnummer, och ingen version lämnas ut utan att testerna gått igenom. Betan distribueras från GitHub. Greasy Fork används först när WPI är klart för alla.

**Versionsnummer.** Betan började med 0.18.0. Rättningar under betan ökar sista siffran (0.18.1, 0.18.2 …), större ändringar ger 0.19.0, och 1.0.0 blir första versionen för alla. Numret består bara av siffror och måste alltid öka, annars hämtar Tampermonkey inte uppdateringen. Numret står på tre ställen som alltid ändras tillsammans: `@version` i skripthuvudet, `WPI_DIAG_VERSION` och `VERSION`. Panelens rubrik visar numret med tillägget *BETA*.

**Från ändring till utlämning**

1. Spara föregående version som jämförelse.
2. Gör ändringen och öka versionsnumret på alla tre ställen.
3. Syntaxkontroll med `node --check`.
4. Kör de automatiska testerna och regressionen mot föregående version.
5. Lämna ut filen.
6. Kör de fem standardplatserna i WME och exportera AI-loggen.
7. Analysera loggen. Bekräftar den inte ändringen rättas den i nästa version.
8. När versionen är godkänd: synka servicesprofilerna och bädda in samma data som skriptets inbyggda kopia (`WPI_BUNDLED_PROFILES`). Ladda sedan upp filen, profilfilen, dokumenten och releasetexten (release-notes/vX.Y.Z.md) till main på GitHub. Releasen skapas då automatiskt, se *Distribution under betan*.

**Synka servicesprofilerna mellan versioner.** Exportera arket som .xlsx, kör `python3 tools/sync_profiles.py arket.xlsx`, rätta eventuella fel i arket och pusha `profiles/services-v2.json` till main. WPI hämtar den nya filen inom ett dygn, eller direkt med *Hämta nu*.

**Distribution under betan.** Skriptet ligger i det publika repot [ulle2waze/wme-place-inspector-se](https://github.com/ulle2waze/wme-place-inspector-se) som `WME_Place_Inspector_SE.user.js`. Filnamnet ändras aldrig, eftersom `@updateURL` och `@downloadURL` pekar på filens raw-adress i `main`. Repot måste vara publikt: från ett privat repo kan Tampermonkey inte hämta filen utan inloggning. Tampermonkey letar efter uppdateringar en gång per dygn, och testarna kan tvinga fram en kontroll i Tampermonkeys meny. raw.githubusercontent.com kan visa den gamla filen i upp till 5 minuter efter en uppladdning. Varje utlämnad version får en release med taggen `vX.Y.Z`, markerad som förhandsversion, med ändringslogg och filen som bilaga. Releasen skapas av arbetsflödet .github/workflows/release.yml när en ny version av skriptet hamnar i main: det läser @version och skapar taggen och releasen om de saknas och releasetexten release-notes/vX.Y.Z.md finns. Sessionen som bygger WPI får inte skapa releaser eller taggar själv. Felrapporter tas emot som ärenden (Issues) i repot, men diagnostikloggar skickas direkt till utvecklaren, eftersom ärendena är offentliga. Manualen och den här beskrivningen ligger i repot som Markdown-filer.

**Publicering för alla.** WPI publiceras på Greasy Fork och synkas från GitHub via webhook. Greasy Forks regler kräver att koden inte är minifierad och att skriptet är högst 2 MB. WPI är 0,6 MB och o-minifierat.

## Kända begränsningar och öppna punkter

Två kända brister finns i 0.18.46, båda från Geminis nya chattsida. Några saker i laddstödet behöver bekräftas i riktiga WME. Dessutom återstår några beslut och städningar.

**Kända brister**

- [ ] Gemini-flödet *Två frågor* hittar inte svaren på Geminis nya chattsida. Standardflödet *En fråga* fungerar.
- [x] Laddstationer: Waze feeds kontonamn är *evcs feed 1*, användar-id 1778360296 (0.18.36).
- [ ] Laddstationer: fältnamnen för laddarna i WME:s äldre datamodell är gissade och ska kontrolleras mot `charging-model` i en logg.
- [x] Laddstationer: betalsätten har WME:s koder i listan (Betalkort = DEBIT, Kreditkort = CREDIT, Plug-in autocharge = PLUG_IN_AUTO_CHARGE), sett i övningsläget (0.18.35).
- [ ] Laddstationer: reservvägen för kontakttyp när listan inte öppnas (`getItems`/`selectItem`) är inte provad mot WME, eftersom Add charger var gråmarkerad i övningsläget.
- [ ] Ett svar som inte går att läsa på den nya sidan får ingen rättningsfråga. Är det ett eget svar som inte går att importera stoppas granskningen efter 10 s med felorsaken (0.18.34). Hittas inget eget svar alls stoppas den efter 4 minuter med *WPI såg inget läsbart slutsvar i Gemini-chatten*.
- [x] Gemini-väntan: loggen 21 december visade att Gemini inte skriver om sina svar (`versions` 1 i alla jobb). Väntan kortades i 0.18.39.
- [ ] Gemini söker ibland inte alls för laddstationer. Med 0.18.40–0.18.41 hände det inte i tolv jobb, men urvalet är litet. Följ `gemini-no-sources` med `searchFailed`.
- [ ] Positions- och dubblettkontrollen gäller bara det inlästa kartområdet. Ligger adressens gata utanför blir positionen grå.
- [x] Laddarrapporter: den första riktiga rapporten från WME kom fram till arket 2026-12-22 (0.18.43).
- [ ] Laddarrapporter: kontakttyperna i formuläret är förslag, inte WME:s egen lista.
- [ ] Operatörslistan: 21 av 57 nätverk saknar webbplats, och listan granskas i Excel-filen. Följ `charging-operator-source` för att se hur ofta svaren får operatörens sida som källa, och `chargingOperator` med `known:false` för nätverk som saknas i listan.
- [ ] ChatGPT: felfraserna i `chatgptErrorShown` är inte bekräftade mot ett riktigt fel i ChatGPT. Ett fel med andra ord fångas ändå av 60-sekundersregeln.
- [ ] Byt AI vid fel: inte provat i riktiga WME. Följ `ai-fallback-queued` och `ai-weak-answer` för hur ofta bytet sker och av vilka orsaker.

**Beslut som behövs**

- [x] Adress till GitHub-repot, så att `@updateURL` och `@downloadURL` kan läggas in.
- [ ] Grundinställning för GPT-start vid ny installation: *efter Geminis fråga* eller *plats för plats*.
- [ ] Om kontrollen av tillfällig chatt före följd- och rättningsfrågor ska bli en spärr, när loggarna visat att den är pålitlig.
- [ ] Om och hur Ofta-värdena i servicesprofilerna ska användas.

**Städning**

- [ ] Ta bort koden för den äldre Gemini-frågan (cirka 250 rader). Den kan inte längre startas.
- [ ] Ta ställning till om Gemini-flödena *Två frågor* och *0.17.9-flöde* behövs, eller kan tas bort.
- [ ] Lägg testerna och analysskripten i repot.

**Granskningsfynd som lämnats utanför**

- En fråga som ännu inte går att läsa räknas som mottagen. Det har aldrig hänt i loggarna.
- En duplicerad WME-flik delar ID med originalet. Bedömt att det inte förekommer.
- En källadress som användaren själv skriver in kontrolleras inte lika hårt som en adress från Gemini.
- Vid import av ett svar för en nedlagd eller flyttad verksamhet får saknade fält ett tomt WME-värde.
- Påfyllningen från servicesprofilen känner bara igen att AI:n tagit ställning mot en service när servicen nämns vid namn. "Endast avhämtning" hindrar alltså inte att Toalett fylls på.
- Google-providern läggs ibland inte till trots träffar, eftersom ingen träff matchar namn och adress tillräckligt väl. Sågs tre gånger den 4 december. Loggen visar inte träffarna, så det är oklart om matchningen är för sträng.

**Begränsningar**

- Bara provat i Chrome. Gränssnitt och frågor finns bara på svenska.
- ChatGPT och Gemini har användningsgränser, särskilt med gratiskonton, och ChatGPT kan logga ut mitt i en körning.
- I standardläget blir ingen plats klar förrän nästan alla är klara. I *plats för plats* tar hela satsen längre. Inget läge ger både första svaret tidigt och kortast total tid, eftersom Geminis klick och ChatGPT:s start inte kan ske samtidigt.
- *Granska med AI* kräver en egen AI-server.
