# WME Place Inspector SE (beta)

Ett Tampermonkey-skript för Waze Map Editor (WME). Det låter ChatGPT och Gemini granska platser (Places) och jämför svaren med uppgifterna i WME: namn, adress, kategori, webbplats, telefon, öppettider med mera.

- Frågorna går till **dina egna** ChatGPT- och Gemini-konton i bakgrundsflikar, alltid som **tillfälliga chattar**. Inget sparas i chatthistoriken.
- Varje svar kontrolleras mot rätt plats-ID innan det visas.
- Skriptet ändrar ingenting i kartan på egen hand. Du väljer vilka förslag du vill använda, och **Spara i WME görs alltid av dig**.

> Detta är en betaversion. Fel kan förekomma och funktioner kan ändras mellan versionerna.

## Krav

- Chrome eller Edge på dator
- Tampermonkey
- Ett ChatGPT-konto och ett Google-konto med Gemini, inloggade i samma webbläsare
- Waze-konto med redigeringsrätt i WME

## Installera

1. Installera **Tampermonkey** från [tampermonkey.net](https://www.tampermonkey.net/).
2. Ge Tampermonkey rätt att köra skript: högerklicka på Tampermonkey-ikonen, välj **Hantera tillägg** (*Manage extension*) och slå på **Tillåt användarskript** (*Allow User Scripts*). I äldre Chrome-versioner slår man i stället på **Utvecklarläge** på sidan `chrome://extensions`.
3. Logga in på [chatgpt.com](https://chatgpt.com) och [gemini.google.com](https://gemini.google.com).
4. **[Installera WPI](https://raw.githubusercontent.com/ulle2waze/wme-place-inspector-se/main/WME_Place_Inspector_SE.user.js)**. Tampermonkey visar en installationssida, där du klickar **Installera**.
5. Ladda om WME. WPI-panelen visas nere till höger när du väljer en plats.

När Tampermonkey frågar om WPI får hämta en webbsida, välj **Tillåt alltid alla domäner** (*Always allow all domains*). WPI hämtar då och då en platss webbplats för att kontrollera att länken stämmer. Sidorna hämtas utan dina inloggningsuppgifter.

## Dokumentation

- [Användarmanual](Anvandarmanual.md): installation, panelen, kartöversikten, jämförelsetabellen och felmeddelanden.
- [System- och processbeskrivning](Systembeskrivning.md): hur WPI är uppbyggt, regler, mätresultat och releaseprocess. För den som underhåller skriptet.

## Uppdateringar

Tampermonkey hämtar nya versioner automatiskt, normalt en gång per dygn. Vill du uppdatera direkt, öppna Tampermonkey-menyn och välj **Sök efter uppdateringar** (*Check for userscript updates*).

Vad som är nytt i varje version står under [Releases](https://github.com/ulle2waze/wme-place-inspector-se/releases).

## Felrapporter och synpunkter

- Skriv gärna under [Issues](https://github.com/ulle2waze/wme-place-inspector-se/issues). Ange WPI-versionen, vad du gjorde och vad som hände.
- Issues är offentliga. Skicka därför diagnostikloggar direkt till utvecklaren, inte som bilaga här.

## Vilka data skickas vart

- **ChatGPT och Gemini:** platsens uppgifter från WME (namn, adress, kategori, kontaktuppgifter, öppettider och liknande) skickas som fråga i ditt eget konto.
- **OpenStreetMap Nominatim:** används bara när du själv söker efter en adress för att flytta en plats.
- **Platsers webbplatser:** hämtas ibland för att kontrollera föreslagna länkar.
- **GitHub:** WPI hämtar listan med standardservices per verksamhetstyp (`profiles/services-v2.json`) från det här repot, högst en gång per dygn. Inga uppgifter skickas.
- Inget skickas till utvecklaren.
