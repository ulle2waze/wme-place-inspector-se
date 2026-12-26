# WPI – Användarmanual (beta)

Version 0.18.46 · uppdaterad 2026-12-26 · [Projektsidan](https://github.com/ulle2waze/wme-place-inspector-se)

## Vad WPI gör

WPI (WME Place Inspector SE) granskar platser i Waze Map Editor med ChatGPT och Gemini och visar förslagen sida vid sida med WME:s uppgifter. WPI ändrar bara i WME när du själv klickar på ett förslag, och sparar aldrig: du granskar och sparar alltid själv i WME.

- **Läser platsen i WME:** namn, kategori, adress, beskrivning, webbplats, telefon, services, öppettider och service providers (länken till motsvarande Google-plats).
- **Frågar AI:** ChatGPT, Gemini eller båda får en fråga om platsen i en bakgrundsflik. Frågan ställs alltid i en tillfällig chatt, så att inget sparas i din chatthistorik.
- **Kontrollerar svaret:** varje svar måste gälla rätt plats, annars används det inte.
- **Visar en översikt:** kartöversikten listar platserna i kartvyn, visar vad som är ifyllt och låter dig starta flera granskningar i rad.

WPI är i beta. Funktioner och utseende ändras ofta, och dina felrapporter är det som gör skriptet bättre.

## Krav och installation

Du behöver Chrome på en dator, tillägget Tampermonkey och vara inloggad i både ChatGPT och Gemini i samma Chrome-profil som WME.

| Krav | Kommentar |
| --- | --- |
| Chrome på dator | WPI är utvecklat och testat i Chrome. |
| Tampermonkey | Installeras från Chrome Web Store. |
| Inloggning i ChatGPT | På chatgpt.com, i samma Chrome-profil. Utan inloggning stoppar WPI med ett rött besked. |
| Inloggning i Gemini | På gemini.google.com, i samma Chrome-profil. |
| Konton | Gratiskonton fungerar, men båda tjänsterna har gränser för hur mycket man får använda dem. Gemini kan säga stopp efter många frågor samma dag. |

**Installera**

1. Installera Tampermonkey från Chrome Web Store eller [tampermonkey.net](https://www.tampermonkey.net/).
2. Ge Tampermonkey rätt att köra skript: högerklicka på Tampermonkey-ikonen, välj **Hantera tillägg** och slå på **Tillåt användarskript** (*Allow User Scripts*). Utan det körs inga skript alls.
3. Öppna installationslänken: **[Installera WPI](https://raw.githubusercontent.com/ulle2waze/wme-place-inspector-se/main/WME_Place_Inspector_SE.user.js)**. Tampermonkey visar skriptets sida. Klicka på **Installera**.
4. Ladda om WME. WPI:s panel visas med versionsnumret i rubriken, till exempel *v0.18.46 · BETA*.
5. Om Tampermonkey frågar om WPI får kontakta en webbplats: välj **Tillåt alltid alla domäner** (*Always allow all domains*). Det är källsidor som WPI läser för att kontrollera en plats, och de hämtas utan dina inloggningsuppgifter.

**Uppdateringar**

Tampermonkey letar efter nya versioner en gång per dygn. När du blir ombedd att prova en ny version direkt: öppna Tampermonkeys meny, välj **Sök efter uppdateringar** och ladda sedan om WME. Vad som är nytt i varje version står under [Releases](https://github.com/ulle2waze/wme-place-inspector-se/releases) på [projektsidan](https://github.com/ulle2waze/wme-place-inspector-se).

## Panelen i WME

Panelen visas i WME när skriptet är installerat. Dra i rubriken för att flytta den. Knapparna i rubriken är de du använder mest.

| Knapp | Vad den gör |
| --- | --- |
| **GPT** | Granskar den markerade platsen med ChatGPT. |
| **✦** | Granskar den markerade platsen med Gemini. |
| **↻** | Läser om platsens uppgifter från WME. |
| **▦** | Öppnar kartöversikten, se avsnittet om kartöversikten nedan. |
| **−** | Minimerar panelen. |

Under rubriken visar panelen den markerade platsen och, efter en granskning, jämförelsetabellen. Listan **Granskade platser** innehåller de platser du har granskat med GPT eller Gemini, eller importerat manuellt, sedan du laddade WME. Den visas när det finns en annan granskad plats än den som är markerad. Välj en plats i listan för att gå tillbaka till den och dess svar.

**Laddstationer.** För en laddstation har tabellen också raderna Location in venue (i WME heter fältet numera *Location in place*), Network, Kostnad, Betalsätt, Access type och Laddare. Överst står **Skapad av** med namn och datum, och en märkning: **Waze feed** (lila), **Redigerare** (grå) eller **Okänd**. Laddstationer som Waze feed har skapat får laddarnas data och beläggning från flödet. Feed-kontot heter *evcs feed 1* och känns igen även när WME inte har läst in namnet. Håll musen över märkningen för mer information. Laddarna läser WPI när du har öppnat fliken med laddarna i WME. Gemini får en fråga för laddstationer som börjar med att söka efter stationen på namn och ort, eftersom Gemini annars ofta svarade utan att söka. ChatGPT och Gemini ombeds också söka först på operatörens egen webbplats för laddning, till exempel allego.eu eller circlek.se. Operatören tas från Network i WME, eller från platsens namn när Network är tomt. Laddkartor används bara när operatörens webbplats saknar uppgiften. För små operatörer utan egen webbplats för laddning skickas bara operatörens namn.

Under Skapad av finns två kontroller som bara använder WME:s egna data:

- **Position:** hur långt stationen ligger från sin adress. WPI mäter till adressens husnummer i WME, eller till närmaste punkt på gatan om husnumret saknas i WME. Under 75 m är grönt, 75–250 m gult och över 250 m rött. Gult eller rött betyder att antingen stationen eller adressen är fel. Föreslår AI:n en annan adress visas även avståndet till den. Ligger adressens gata utanför den inlästa kartan blir rutan grå. Zooma då ut och välj platsen igen.
- **Dubbletter:** andra laddstationer inom 50 m. Är den ena skapad av Waze feed och den andra inte blir det rött (*trolig dubblett*), andra par blir gula (*möjlig dubblett*).
- **Visa på kartan** ritar en orange ring runt stationen, en streckad linje till en blå punkt där adressen ligger och röda ringar runt eventuella dubbletter, och zoomar så att allt syns. Klicka igen, eller välj en annan plats, för att ta bort markeringarna.

Kontrollerna hittar grova fel, till exempel fel kvarter, gata eller ort, men inte en station som ligger lite fel på samma parkering.

Under tabellen finns delar som du använder ibland:

- **Flytta plats** skapar en osparad kopia av platsen på en ny position, som du anger med koordinater eller en adress. Bocka för **Radera den gamla platsen** om WPI också ska radera den gamla platsen. Bilder, Google-kopplingen och platsens historik följer inte med. Inget sparas förrän du sparar i WME, och du kan ångra med WME:s ångra-knapp.
- **Manuell import:** klistra in text om platsen, till exempel svaret från en annan AI-tjänst, text från en webbsida eller egna anteckningar. Gemini tolkar texten utan webbsökning, och förslagen visas i kolumnen Manuell. Svar i WPI-format importeras direkt. Små avvikelser i formatet godtas, till exempel en tom lista i stället för en förklaring eller ett felstavat schemanamn som *wpi-ai-07*. **Kopiera WPI-frågan** kopierar WPI:s fråga, så att du kan ställa den i en annan AI-tjänst. **Rensa** tömmer textrutan och kolumnen Manuell.
- **Granska med AI** använder en egen AI-server. Den kräver en serveradress och behövs inte för granskning med ChatGPT och Gemini. Här finns också fältet **Officiell butikssida**, där du kan klistra in platsens egen webbsida som stöd för Gemini.
- **Avancerat och felsökning** innehåller **Servicesprofiler** (se avsnittet om servicesprofiler), export av rapport och JSON samt **Diagnostik**.

Raden längst ner påminner om grundregeln: *ändrar endast lokalt i WME · du sparar själv*. Här visas också status och pågående granskningar.

## Granska en plats

En granskning med både ChatGPT och Gemini tar ungefär 30–40 sekunder för en plats. Du kan arbeta vidare i WME under tiden.

1. Markera platsen i WME. WPI byter då WME:s redigeringspanel till fliken **Allmänt**, där namn, adress och External providers finns. Byter du själv flik efteråt står den kvar.
2. Klicka på **GPT** eller **✦** i panelens rubrik. Vill du använda båda på en gång startar du från kartöversikten med **Granska med: Båda**.
3. WPI öppnar ChatGPT eller Gemini i en flik i bakgrunden, slår på tillfällig chatt, kontrollerar att den verkligen är på och skickar frågan.
4. När svaret är klart läser WPI det, kontrollerar att det gäller rätt plats och visar det i jämförelsetabellen.

Några saker att tänka på:

- **Låt AI-flikarna vara.** Klicka inte i dem och stäng dem inte medan en granskning pågår. WPI arbetar i dem åt dig. Stänger du ändå en ChatGPT-flik mitt i en granskning stoppar WPI den med ett rött besked. Visar Gemini svaret som ett träd, med knapparna Tree och Kod, klickar WPI själv på Kod för att kunna läsa svaret.
- **Tillfällig chatt är alltid på.** WPI skickar aldrig en fråga om tillfällig chatt inte går att bekräfta. Då stoppar granskningen i stället.
- **Google-länken hjälper.** Har platsen en service provider med länk till Google skickar WPI med den. Den innehåller ofta adressen även när adressen saknas i WME.
- **Officiell butikssida.** Klistra in platsens egen webbsida under **Granska med AI → Officiell butikssida** om Gemini har svårt att hitta rätt källa. WPI hämtar då sidan och skickar med den till Gemini. Adressen kan skrivas med eller utan https://.
- **WPI väntar tills Gemini är klar.** WPI tar svaret först när Gemini har slutat arbeta, och finns flera svar på sidan tas det med flest källor. Ett svar utan källor godtas tidigast 10 sekunder efter frågan, och direkt om Gemini skriver att sökningen inte gick.
- **Svar utan källor.** Svarar Gemini utan källor har den oftast inte sökt på webben. WPI ställer då frågan en gång till i en ny tillfällig chatt, sist i Gemini-kön. Under väntan är Gemini-rutan blå. Ger även andra försöket inga källor visas en röd varning. Skriver Gemini själv att webbsökningen inte gick, till exempel *Webbsökning kunde inte genomföras*, görs inget nytt försök. Svaret visas direkt med beskedet att Gemini inte kunde söka.
- **Öppettider utan källa.** Anger AI:n öppettider utan egen källa används källan på öppettidsraden. Finns ingen källa alls tas öppettiderna bort och raden visar *Kan inte verifieras*. Resten av svaret används som vanligt. Tidigare förkastades hela svaret.
- **ChatGPT-flikarna återanvänds.** De ligger kvar mellan granskningar. Stäng dem med **Avsluta GPT-sessioner** under Diagnostik när du är klar för dagen.

## Kartöversikten och startkön

Kartöversikten (**▦**) listar platserna i den aktuella kartvyn och låter dig starta granskningar av flera platser direkt efter varandra. Klicka på ett platsnamn för att markera platsen i WME. Den plats som är vald i WME är gulmarkerad med en blå kant i listan, och listan rullar dit. Håll musen över en rad för att se platsen markerad med en orange ring på kartan.

**Storlek.** Dra i höger kant, nederkant eller hörnet för att ändra storleken. Bredden stannar när alla kolumner syns. Höjden går bara att minska, och den valda platsen syns hela tiden, till slut som enda rad. Dubbelklicka på kanten för att återställa. Storleken sparas.

Raden direkt ovanför tabellen förklarar färgerna med samma rutor som i tabellen: till vänster rutorna för GPT och Gemini, till höger WME-fälten.

**Kolumner**

- **Kryssruta:** tar med platsen i **Granska alla**. Bocka ur de platser du vill hoppa över. Raden blir då grå. Kryssrutan i rubrikraden bockar i eller ur alla. Urbockningen gäller tills du laddar om WME.
- **Redigerad:** när platsen senast ändrades i WME.
- **Start, GPT, Gemini, Tid:** starta en granskning, AI:ns läge och hur länge granskningen tagit sedan du klickade.
- **Kat., Adress, Beskr., Provider, Webb, Tel., Services, Tider:** 🟩 ifyllt, 🟨 kontrollera, 🟥 saknas eller ogiltigt. Rutorna uppdateras direkt när platsen ändras, även innan du sparat. Adress räknar gata, husnummer och ort, och blir gul när någon av dem saknas. Services blir gul när en service saknas som enligt servicesprofilen alltid gäller för verksamhetstypen, till exempel Toalett för en restaurang.
- **Laddstationer:** finns det laddstationer i listan visas också kolumnerna **Skapad**, **Läge** (Location in venue), **Nätverk**, **Kostnad**, **Betalsätt**, **Åtkomst**, **Laddare**, **Position** och **Dubblett**. Skapad visar *Feed* (Waze feed), *Redig.* (redigerare) eller *?*, och räknas inte när kompletta platser döljs. Position och Dubblett är samma kontroller som i panelen, se Panelen i WME. De räknas bara som ofullständiga när de är gula eller röda. Håll musen över rutan för att se avståndet eller vilken station det gäller. De andra rutorna har samma färger som WME-fälten, och ⬜ grå betyder att WPI inte kan läsa fältet för platsen. Välj då platsen i WME och öppna fliken med fältet. Andra platser har tomma rutor i laddkolumnerna.

**Filter:** välj kategorier, dölj platser där alla WME-fält är ifyllda (även om ett AI-svar inte är markerat), eller filtrera på senaste redigering med **Redigerade**. Där väljer du *alla*, *äldre än* (platser som inte redigerats under perioden) eller *senaste* (bara platser som redigerats under perioden), och antalet dagar från 1 till 365. Listan uppdateras av sig själv när WME har läst in nya kartdata och när en plats ändras. **Läs om kartvyn** ritar om listan om den inte har hängt med.

**Starta flera platser**

1. Välj **Granska med:** GPT, Gemini eller Båda. Med **Byt AI vid fel** ikryssat startar den andra tjänsten automatiskt om den du valde inte ger något användbart svar (se nedan).
2. Klicka **Start** på alla platser du vill granska, direkt efter varandra. Varje klick läggs i en kö och rutorna blir blå med en gång.
3. WPI startar platserna en i taget och sköter väntetiderna själv. Klickar du på en plats i listan medan kön arbetar väljs den när kön har läst in platserna. Du behöver inte klicka igen.

**Granska alla.** Knappen **Granska alla (n)** granskar de ikryssade platserna i listan som inte redan har ett svar eller granskas just nu. Siffran visar hur många det blir. Högst 20 platser tas per omgång, och är de fler visar knappen till exempel *Granska 20 av 34*. Omgången följer **Granska med**. Högst 5 granskningar per tjänst pågår samtidigt, och så fort en blir klar startar nästa. Väntande platser har blå rutor. Klicka på en blå ruta för att ta bort platsen ur omgången. Knappen visar **Stoppa (n kvar)** medan omgången pågår: Stoppa tar bort de väntande, medan de som redan har startat blir klara. Når ChatGPT eller Gemini sin användningsgräns stoppas omgången.

**Arbeta med en plats under tiden.** Har du själv valt en plats i WME startar kön och Granska alla de andra platserna i bakgrunden, utan att byta plats. Frågan byggs då av platsens uppgifter i WME. Google-texten från External providers följer bara med om platsen har varit öppen tidigare. Har du ingen plats vald väljer WPI platserna en i taget, och då följer Google-texten med.

**Byt AI vid fel.** Kryssrutan sitter bredvid **Granska med** och är på som standard. Granskas en plats bara med GPT eller bara med Gemini, startar den andra tjänsten automatiskt när den första
- misslyckas, till exempel när den inte svarar, visar ett fel, har nått sin gräns eller ger ett svar som inte går att använda, eller
- ger ett svagt svar: sökningen misslyckades, svaret saknar källor (för Gemini efter det andra försöket) eller inget fält är verifierat. Avvikelser och fält som saknas i WME räknas som verifierade.

Bytet sker en gång per plats. Det sker inte om den andra tjänsten redan granskar eller har granskat platsen, inte om du själv avbryter, och inte för inklistrad text. Ett besked visar vad som hände, till exempel *Circle K Laddstation – Gemini gav inga källor. GPT tar över.* Bytet startar i bakgrunden och väljer inte om platsen i WME. Är den andra tjänstens platser upptagna väntar bytet, i högst 15 minuter. Bytet gäller också granskningar som du startar från panelen.

En plats med ett AI-svar som du inte har följt upp ligger kvar i listan även när du flyttat kartan, markerad *utanför kartvyn*.

**Rutornas färger under GPT och Gemini**

| Färg | Betyder | Klick på rutan |
| --- | --- | --- |
| Blå | Väntar: i startkön, på sin tur eller på ett nytt försök när Gemini svarat utan källor | Tar bort platsen ur startkön |
| Röd | AI:n arbetar | Stoppar granskningen |
| Grön | Svaret är klart | Markerar platsen som klar (svart) |
| Svart | Sparat i WME eller markerat som klart | Tar bort markeringen |
| Gul | Fel eller avbrutet | – |
| Grå | Ingen granskning | – |

**Hur länge det tar med flera platser** beror på inställningen GPT-start, se Inställningar. Med fem platser blir alla klara efter ungefär 1,5 minut i standardläget, eller första platsen efter 35–40 sekunder och sedan en plats ungefär var 22:a sekund med *plats för plats*.

## Jämförelsetabellen

Tabellen visar WME:s värde och AI:ns förslag fält för fält, med ChatGPT och Gemini bredvid varandra. Kolumnerna är **WME**, **ChatGPT**, **↔** och **Gemini**.

Har du använt Manuell import visas också kolumnen **Manuell**, med samma ikoner som för ChatGPT och Gemini.

**I värdekolumnerna**

- **✓ OK:** AI:n håller med om värdet i WME.
- **Ett värde i färg:** AI:ns förslag till nytt värde.
- **saknas / tomt** i WME-kolumnen: fältet är tomt i WME.
- **ej verifierat:** AI:n hittade ingen källa för fältet.
- **Manuell kontroll** under ett värde: AI:n är osäker. Kontrollera själv innan du använder förslaget.
- **Services:** det som redan finns i WME står i vanlig färg och AI:ns källbelagda tillägg i källans färg. Services från servicesprofilen står på en egen rad i grått med plustecken, till exempel *+ Betalkort, Toalett*. Kontrollera dem innan du lägger in.
- **Ljusröd rad** för Gatunamn, Husnummer eller Ort: någon AI föreslår en annan adress än WME. Kontrollera om platsen har flyttat eller ligger fel.
- **Ljusröd Service providers:** gatan eller husnumret i Google-texten skiljer sig från WME. Håll musen över rutan för att se vad som skiljer. En annan postort ger bara en notering, eftersom postorten ofta skiljer sig från WME:s ort.
- **Lång beskrivning:** håll musen över texten för att se hela, eller klicka på texten för att fälla ut den. Klicka igen för att fälla ihop.

**Kolumnen ↔** jämför ChatGPT med Gemini: **=** samma uppgift, **≠** olika uppgifter, **–** går inte att jämföra. För Services jämförs bara AI:ernas egna fynd, utan profilens tillägg.

**Ikonerna vid ett förslag**

| Ikon | Vad den gör |
| --- | --- |
| ↗ | Öppnar källan. Grön: länken matchar verksamhetens egen domän. Blå: annan källa. Röd: källa saknas eller kunde inte kontrolleras. |
| ⧉ | Kopierar värdet. |
| ✎ | Lägger in värdet i WME. Du sparar sedan själv. |
| ⓘ | Visar AI:ns kommentar till fältet. |

**Symbolen efter AI:ns namn** i tabellens rubrik gäller verksamhetens status. Klicka på den för förklaring och källor.

| Symbol | Betyder |
| --- | --- |
| ✓ | Aktiv, med källa |
| ? | Osäkert |
| Ⅱ | Tillfälligt stängd |
| → | Flyttad |
| × | Permanent stängd. Kontrollera källan innan du tar bort något i WME. |
| – | Inte kontrollerad |

## Föra in förslag i WME och spara

Du bestämmer vilka förslag som förs in, och du sparar alltid själv med WME:s vanliga Spara-knapp.

1. Gå igenom tabellen. Kontrollera källan (↗) för förslag som är markerade **Manuell kontroll**, och när ChatGPT och Gemini säger olika (**≠**).
2. Klicka på **✎** vid de förslag du vill använda. Värdet läggs in i WME som en osparad ändring.
3. Kontrollera platsen i WME:s eget redigeringsfält.
4. Spara i WME. När WPI ser att ändringarna sparats blir platsens ruta svart i kartöversikten.

Vill du ångra innan du sparat använder du WME:s ångra-knapp som vanligt.

**Laddstationer.** ✎ och Alla → WME fungerar för Location in venue, Network, Kostnad, Betalsätt och Access type. Network väljs ur WME:s lista över nätverk, och ett entydigt kortare namn räcker, till exempel *Vattenfall* för *Vattenfall InCharge*. Betalsätt läggs till: de betalsätt som redan finns i WME tas inte bort, även om de inte står i förslaget. Location in venue får vara högst 270 tecken. För Laddare lägger **✎** in laddaren i WME:s formulär för nya laddare. Importerade laddare är låsta i WME och kan inte ändras av WPI. Saknar platsen adress helt i WME använder WPI kartområdets län och land när gata, husnummer eller ort läggs in.

**Rapportera laddare.** Laddarnas antal, typ och effekt går ofta inte att ändra i WME, eftersom laddare från Waze feed är låsta. Klicka **Rapportera laddare** under positionskontrollen för att rapportera fel laddare till arket *WPI – Charger reports*:

1. **I WME** visar laddarna som WME har nu. WPI läser dem när du har öppnat fliken med laddarna.
2. **Rättelse** är förifylld från AI:ns förslag, med en rad per laddartyp: antal, kontakttyp och effekt i kW. Ändra det som behövs, lägg till rader eller ta bort dem. Med **Fyll i från** byter du mellan AI-kolumnerna och WME.
3. **Källa** är förifylld med AI:ns länk för laddarna. Klistra gärna in operatörens sida för just den stationen, en https-länk per rad.
4. **Kommentar** krävs om du inte har någon källa, till exempel *sett på plats 2026-12-20*.
5. Tryck **Skicka**. Raden hamnar i arket med ditt WME-namn och status New. **Kopiera rad** ger raden för att klistra in den själv, om sändningen inte fungerar och du har tillgång till arket.

Har platsen redan en öppen rapport (status New eller Reported) läggs ingen ny rad till, och WPI visar vilken rad som redan finns. Varje redigerare kan skicka högst 30 rapporter per dag.

Arket är på engelska. Kontakttyper som *Typ 2 - Mennekes* står där som *Type 2 - Mennekes*, och skaparen som *Waze feed* eller *Editor*. **Blir i arket** i formuläret visar rättelsen som den kommer att stå i arket. Statusarna i arket är New, Reported och Fixed. Har rapporten flera källor blir var och en en egen klickbar länk i arket.

**Alla → WME.** Under varje AI-kolumn finns **Alla → WME**, som lägger in alla den AI:ns förslag på en gång. Rader med förslag har en kryssruta till höger om fältnamnet. Bocka ur de fält du inte vill ha med: raden blir grå och knappen visar till exempel **Valda (9) → WME**, med antalet fält som läggs in. Valen gäller tills du väljer en annan plats. Håll musen över knappen för att se hela texten.

**Redigera själv.** Klicka på **Redigera** under tabellen. Alla WME-fält blir redigerbara på en gång, och fält du ändrar blir blå. ✎ vid ett AI-förslag fyller då i fältet i stället för att lägga in värdet direkt, så att du kan justera det. Klicka **→ WME** för att föra in de ändrade fälten, eller **Avbryt**. Det du har skrivit ligger kvar om ett AI-svar kommer in under tiden.

## Servicesprofiler

Servicesprofilerna talar om vilka services som normalt alltid finns för en verksamhetstyp eller kedja, till exempel Betalkort och Toalett för en restaurang. De gör att förslagen på Services blir mer lika mellan platserna.

- **Var de finns:** i ett delat Google-ark som utvecklaren och testarna redigerar. Länken får du av utvecklaren. Varje rad är en verksamhetstyp med WME-kategorier och eventuella namnmönster. Fliken Kedjor har egna rader för kedjor, till exempel McDonald's, med namnmönster och den verksamhetstyp kedjan hör till.
- **Alltid, Ofta och tomt:** Alltid används av WPI. Ofta sparas i arket men används inte just nu. En tom ruta betyder att servicen bara föreslås när en källa visar den.
- **Så används de:** profilen skickas med i frågan till AI:n, som bara ska föreslå services som en källa visar och säga till om något talar emot profilen. WPI lägger själv till de Alltid-services som saknas, i grått med plustecken, om AI:n inte har tagit ställning mot dem. Det AI:n hittar med källor går alltid före profilen.
- **Vilken profil en plats får:** en kedja går först. Kedjans namnmönster måste finnas som hela ord i namnet, så *MAX* träffar *MAX Burgers* men inte *ICA Maxi*. Har kedjan en verksamhetstyp i kolumnen Verksamhetstyp gäller den bara platser som har någon av typens kategorier. Flera typer skrivs med kommatecken emellan. Annars en verksamhetstyp där namnet innehåller något av namnmönstren, till exempel *pizz* för Pizzeria. Träffar flera mönster vinner det längsta. Sist en verksamhetstyp som matchar platsens kategori.
- **När ändringar gäller:** när utvecklaren har synkat arket till projektsidan. WPI hämtar listan en gång per dygn. Under **Avancerat och felsökning → Servicesprofiler** ser du vilken lista som används och när den synkades, och **Hämta nu** hämtar den direkt.

## Inställningar

Inställningarna finns under **Avancerat och felsökning → Diagnostik**. Den enda du har anledning att ändra är **GPT-start**, och bara om du granskar flera platser i rad.

| Inställning | Val | När du väljer den |
| --- | --- | --- |
| GPT-start | **efter Geminis fråga** (standard) | Du vill ha alla platser klara så snabbt som möjligt. Inga svar blir klara förrän nästan alla är klara. |
| GPT-start | **plats för plats** | Du vill börja arbeta med första platsen direkt. Platserna blir klara en i taget, men hela satsen tar längre. |
| GPT-start | **efter Geminis svar** | Reserv om de andra lägena krånglar. Långsammast. |
| Gemini-flöde | **En fråga** (standard) | Låt stå. De andra valen finns för jämförelser under utvecklingen. |
| Felinjektion | **av** | Ska alltid vara av. Valet används bara för att testa WPI:s felhantering. |

Granskar du en plats i taget spelar GPT-start ingen roll.

## Felmeddelanden och vad du gör

Meddelanden som kräver att du gör något visas i rött i panelen och i kartöversikten. WPI skickar hellre ingen fråga alls än en fråga som inte uppfyller kraven.

| Meddelande | Vad du gör |
| --- | --- |
| ChatGPT är utloggat. | Logga in på chatgpt.com i samma Chrome-profil och starta om GPT-granskningen. |
| Gemini tar inte emot WPI:s klick just nu. | Vänta någon minut och starta om Gemini-granskningen. Kvarstår felet: ladda om Gemini-sidan eller logga in på nytt. |
| Geminis tillfälliga chatt kunde inte bekräftas. Ingen fråga skickades. | Starta om granskningen. Ingen fråga skickades till Gemini. |
| Gemini visar en annan fråga än den WPI skickade. Svaret används inte. | Starta om granskningen. |
| WPI kunde inte fylla i hela frågan i Geminis skrivfält. | Starta om Gemini-granskningen. Kvarstår felet: skicka AI-loggen. |
| WPI såg inget läsbart slutsvar i Gemini-chatten. | Starta om granskningen. Kvarstår felet: titta i Gemini-fliken om svaret syns och skicka AI-loggen. |
| WPI förkastade Geminis slutsvar: … | Geminis svar gick inte att använda, av skälet som står efter kolonet. Starta om granskningen. Kvarstår felet: skicka AI-loggen och gärna Geminis svar. |
| Gemini kunde inte söka på webben och gav inga källor. | Gemini skrev själv att webbsökningen inte gick. Jämför med ChatGPT, eller granska med Gemini igen senare. |
| GPT stoppades efter 10 minuter utan komplett svar | Titta i ChatGPT-fliken efter felmeddelanden eller gränser, och starta om. Tiden räknas från att frågan skickades. |
| ChatGPT visade ett felmeddelande i chatten. | Starta om GPT-granskningen. Med **Byt AI vid fel** tar Gemini över automatiskt. |
| ChatGPT slutade utan att ge något svar. | ChatGPT slutade skriva och inget svar kom på en minut. Starta om GPT-granskningen. Med **Byt AI vid fel** tar Gemini över automatiskt. |
| … kunde inte ta över: … | Den andra tjänsten kunde inte starta, av skälet efter kolonet, till exempel en användningsgräns. Starta den själv senare. |
| Kunde inte bekräfta att frågan skickades. | Titta i ChatGPT-fliken innan du försöker igen, så att frågan inte skickas två gånger. |
| Alla GPT-platser är upptagna / Alla Gemini-granskningar pågår | Vänta tills någon granskning är klar och klicka Start igen. |
| Vänta tills startkön är klar. | Visas om du startar en granskning eller en tolkning från panelen medan startkön arbetar. Vänta några sekunder. En plats du klickar på i kartöversikten väljs automatiskt när kön är klar. |
| WME har bytt plats. Starta granskningen igen från listan. | Platsen ändrades under starten. Starta om från kartöversikten. |
| Gemini har nått sin användningsgräns. | Vänta tills gränsen återställs, eller granska med GPT. WPI stoppar de Gemini-granskningar som inte hunnit skickas. |
| ChatGPT har nått sin användningsgräns. | Vänta tills gränsen återställs, eller granska med Gemini. WPI stoppar de GPT-granskningar som inte hunnit skickas. |
| Gemini gav inga källor, inte heller i en ny chatt. | Kontrollera Geminis förslag extra noga, eller jämför med ChatGPT. |
| Hittade inte Location in place / Network / Kostnad / Betalningssätt i WME. | Välj laddstationen i WME, öppna fliken Allmänt och klicka ✎ igen. |
| Nätverket "…" finns inte entydigt i WME:s lista. | Välj nätverket själv i WME. WPI väljer bara när namnet passar ett enda nätverk. |
| Okänt betalsätt: … | Välj betalsättet själv i WME. WPI känner igen WME:s betalsätt på svenska och engelska. |
| Det finns redan en öppen rapport för platsen (rad …). | Platsen är redan rapporterad. Har du mer att lägga till: komplettera raden om du har tillgång till arket, annars kontakta utvecklaren. |
| Rapporten kunde inte skickas: … | Försök igen om en stund. Har du tillgång till arket: tryck **Kopiera rad** och klistra in raden under sista raden. Kvarstår felet: skicka AI-loggen. |
| Ange en källa eller förklara i kommentaren. | Klistra in en https-länk som visar laddarna, eller skriv i kommentaren hur du vet, till exempel sett på plats. |
| ChatGPT-fliken stängdes innan svaret kom. | Starta om GPT-granskningen. |
| Den gamla platsen kunde inte raderas. | Flyttkopian är skapad. Radera den gamla platsen själv i WME. |
| Adressen i Officiell butikssida kan inte användas. | Skriv en hel adress, till exempel https://exempel.se, eller töm fältet. |
| Platsen saknar adress i WME och WPI hittade inget län eller land för kartområdet. | Lägg in orten i WME först och prova sedan igen. |
| Servicesprofilerna kunde inte hämtas. | Inget du behöver göra. WPI använder den senast hämtade listan eller den som följer med skriptet. Prova **Hämta nu** senare. |

Användningsgränserna nås oftast med gratiskonton, efter många frågor samma dag. Den andra AI:n fortsätter som vanligt så länge gränsen gäller.

## Rapportera fel under betan

En felrapport med AI-loggen går nästan alltid att lösa. Utan logg blir det gissningar.

1. Exportera loggen så snart som möjligt efter felet: **Avancerat och felsökning → Diagnostik → Kopiera AI-logg**. Loggen hamnar i urklipp.
2. Klistra in den i en textfil.
3. Skicka filen tillsammans med versionsnumret (står i panelens rubrik), ungefärlig tid, vilka platser det gällde och vad du gjorde. En skärmbild av panelen eller kartöversikten hjälper ofta.

**Vad loggen innehåller:** tidpunkter för varje steg i WME och i AI-flikarna, platsernas namn och ID, adresser och källadresser som AI:n använt. Den innehåller inte dina inloggningsuppgifter. Loggen sparas bara i din webbläsare tills du kopierar den, och äldre poster rensas automatiskt.
