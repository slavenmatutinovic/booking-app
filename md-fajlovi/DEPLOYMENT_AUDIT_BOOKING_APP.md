# Tehnički audit aplikacije za rezervacije — spremnost za produkcioni deployment

**Datum pregleda:** 9. decembar 2026.  
**Pregledani materijali:** `ceo-kod-2026-12-09_17-25.txt` (snapshot izvornog koda) i `schema.prisma`.  
**Vrsta pregleda:** statička analiza arhitekture, API ugovora, datuma/vremena, baze, testova, konfiguracije i bezbednosti.

> **Zaključak: NO-GO za produkcioni deployment u prikazanom stanju.** U dostavljenom snapshot-u postoje najmanje četiri direktna funkcionalna blokatora (neispravan start backend-a, neusaglašeni odgovori API-ja za rezervacije i cene, neispravno odobravanje zahteva i neuspešna validacija izmene sezonske cene), kao i ozbiljne bezbednosne i integritetske slabosti. Preporuka je da se prvo poprave P0/P1 stavke iz ovog dokumenta, zatim pokrenu build, integracioni, timezone i red-team testovi nad izolovanim okruženjem.

---

## 1. Sažetak procene

Ocene su ekspertska procena na osnovu dostavljenog koda, a ne rezultat izvršavanja build-a ili testova.

| Oblast | Ocena | Procena spremnosti | Glavni razlog |
|---|---:|---|---|
| Backend build/start | **2/10** | Blokirano | `tsconfig` emituje drugačiju putanju od one koju `npm start` pokreće. |
| Frontend build | **3/10** | Vrlo rizično | Test fajlovi uključeni u TypeScript build importuju module kojih nema u dostavljenom stablu. |
| API ugovori FE/BE | **2/10** | Blokirano | Rezervacije, sezonske cene i odobravanje zahteva imaju neusklađene formate. |
| Datumi i vremenske zone | **6/10** | Dobra osnova, nedosledna primena | Shared `YMDString` model je dobar; pojedini UI i API adapteri ga narušavaju. |
| Baza i integritet podataka | **5/10** | Potrebna dorada | Nema DB zaštite od preklapanja; timestamp polja nisu eksplicitno `TIMESTAMPTZ`. |
| Bezbednost | **4/10** | Značajni rizici | Višak globalnog rate limit-a, host-header redirect, neatomarna verifikacija i PII u logovima/backup-u. |
| Testovi | **2/10** | Nedovoljno za release | Testovi su delom zastareli, imaju nepostojeće importe i potencijalno destruktivno čiste bazu. |
| Operacije i deployment | **2/10** | Nedovoljno definisano | Nema vidljivog produkcionog migration procesa, health check ponašanje i backup strategija imaju probleme. |
| **Ukupna procena** | **3/10** | **NO-GO** | Potrebne su korekcije pre puštanja korisničkog saobraćaja. |

### Najvažniji nalazi

1. **Backend start komanda verovatno pokazuje na pogrešan JS fajl.** `rootDir: "../"` uz `outDir: "./dist"` čuva direktorijum `backend/src` u izlazu, a skripta pokušava `node dist/server.js`.
2. **Kalendar ne dobija rezervacije u formatu koji očekuje.** Backend vraća niz `ApiBooking[]`, frontend očekuje objekat `{ bookings: [...] }`.
3. **Prvo učitavanje sezonskih cena vraća drugačiji JSON oblik od narednih učitavanja iz keša.** Cold path vraća `{ mappedRates }`, cache path `{ rates }`.
4. **Odobravanje zahteva iz UI-ja šalje samo `requestId`, ali middleware traži i `guest` i `email`.** Odobravanje zato pada na validaciji pre nego što kontroler stigne da uzme podatke iz baze.
5. **Izmena cene sezonskog bloka ne može proći validaciju.** Šema zahteva `params.id`, dok `validateBody` prosleđuje samo `req.body`.
6. **Otkazana rezervacija može ponovo postati potvrđena bez provere konflikta.** PATCH sa `{ "status": "CONFIRMED" }` ne ulazi u postojeću proveru zauzetosti ako datumi nisu promenjeni.
7. **Moguće je kreirati rezervaciju ili zahtev za soft-deleted apartman.** Write putanje zaključavaju apartman po ID-ju, ali ne proveravaju `isDeleted = false`.
8. **Rate limiter od 30 zahteva u minutu montiran je na ceo `/api`, ne samo na `/api/logs`.** To može blokirati normalne korisnike iza istog NAT-a.
9. **Date-only vrednosti se na jednom UI mestu formatiraju preko lokalnog `Date` objekta.** U vremenskim zonama zapadno od UTC prikaz može pokazati prethodni dan.
10. **Backup sadrži PII i verifikacione tokene, a puni backup se pokreće posle svake izmene/otkazivanja rezervacije.** To povećava bezbednosni i availability rizik.

---

## 2. Obim, način rada i ograničenja

Pregledani su dostupni isečci i fajlovi za:

- `shared/dates.ts`, `shared/validators.ts`, `shared/pricing.ts` i shared domenske tipove;
- backend kontrolere za rezervacije, zahteve gostiju, apartmane, sezonske cene i autentikaciju;
- Express server, rute, middleware, Prisma konfiguraciju i Prisma šemu;
- frontend API klijente, kalendar, upravljanje cenama, hook-ove, testove i Vite/TypeScript konfiguraciju;
- testove backend-a i E2E scenarije;
- backup, email i logging implementaciju.

### Šta nije urađeno

Ovo je **statički audit**. U ovom okruženju nisu bili dostupni pokrenut backend/frontend, stvarna PostgreSQL instanca, produkcioni `.env`, SMTP nalog, reverse proxy, CI/CD sistem niti instalirano okruženje aplikacije. Zbog toga nisam izvršio:

- `npm install`, `npm run build`, `npm test`, `npx vitest` ili Playwright testove;
- stvarne HTTP zahteve prema aplikaciji;
- SQL migracije niti testove nad stvarnom PrismaPg konekcijom;
- aktivni penetration test nad živim sistemom;
- test stvarnog ponašanja PostgreSQL `DATE` adaptera u svim vremenskim zonama.

Nalazi su zato označeni kao **potvrđeni iz koda**, **vrlo verovatni**, ili **potrebna runtime provera**. Ne može se pošteno garantovati da je ovo apsolutno svaki bug u aplikaciji — moguće je da snapshot ne sadrži sve fajlove i runtime podešavanja. Međutim, navedeni nalazi su dovoljni da se deployment zaustavi dok se ne provere i otklone.

### Skala prioriteta

- **P0 — release blocker / kritično:** build/start, rezervacije, autorizacija, gubitak ili korupcija podataka, direktno zaobilaženje poslovnog integriteta.
- **P1 — visoko:** ozbiljan availability/security problem ili ključna funkcionalnost koja ne radi.
- **P2 — srednje:** privatnost, neispravno ponašanje u određenom toku, nekonzistentnost ili rizik koji zahteva konkretne uslove.
- **P3 — nisko:** održivost, tipovi, UX ili tehnički dug koji ne blokira neposredno osnovni tok.

---

## 3. Deployment i build — detaljna procena

### DEP-01 — Backend `npm start` verovatno pokreće pogrešnu putanju

**Prioritet: P0 — release blocker. Potvrđeno iz konfiguracije; izlaz treba potvrditi build-om.**

- `backend/tsconfig.json`: `rootDir` je `"../"`, a `outDir` `"./dist"`.
- Ulazna datoteka je `backend/src/server.ts`.
- TypeScript čuva strukturu u odnosu na `rootDir`, pa se očekuje izlaz u stilu `backend/dist/backend/src/server.js` (uz shared kod u `backend/dist/shared/...`).
- `backend/package.json` međutim definiše `"start": "node dist/server.js"` i `main: "dist/server.js"`.

**Posledica:** produkcioni proces može pasti sa `MODULE_NOT_FOUND` odmah pri startu, iako je `tsc` uspešno završio kompilaciju.

**Popravka:** izabrati jednu konzistentnu strukturu:

- ili promeniti `rootDir` na `"./src"`, izdvojiti shared paket tako da se kompajlira/uvozi kroz definisan workspace build, pa zadržati `dist/server.js`;
- ili zadržati `rootDir: "../"` i podesiti `start` na stvarnu emitovanu putanju.

Ne menjati napamet. Prvi acceptance test mora biti: `npm run build`, zatim proveriti stvarno stablo `backend/dist`, pa pokrenuti isti artefakt komandom koju koristi produkcija.

### DEP-02 — Frontend build uključuje test fajlove koji importuju nepostojeće module

**Prioritet: P0/P1 — vrlo verovatan build blocker u dostavljenom snapshot-u.**

`frontend/tsconfig.app.json` uključuje ceo `src`, a `frontend/src/tests/dates-and-pricing.test.ts` i `frontend/src/tests/stress-and-attack.test.ts` dinamički importuju `../utils/dates` i `../utils/pricingCalculator`. U dostavljenom stablu `frontend/src/utils` postoji samo `remoteLogger.ts`; navedeni moduli nisu prisutni.

**Posledica:** `tsc -b` u `frontend/package.json` skripti `build` može pasti na `TS2307: Cannot find module ...`, pre nego što Vite napravi produkcioni bundle.

**Popravka:** ne dodavati nasumične dummy module. Ili ažurirati testove da koriste stvarne `shared/dates.ts` i `shared/pricing.ts`, ili testove izbaciti iz build tsconfig-a i pokretati ih zasebno kroz Vitest. Testove svakako treba uskladiti sa stvarnim tipovima i ponašanjem.

### DEP-03 — Frontend build ima `sourcemap: true`

**Prioritet: P2. Potvrđeno.**

`frontend/vite.config.ts` uključuje `build.sourcemap: true`. Ako se `dist` javno servira sa `.map` fajlovima, browser može preuzeti originalne izvore i komentare.

**Popravka:** u produkciji isključiti javne source map fajlove ili ih generisati kao `hidden` i slati privatnom error-monitoring servisu. Source map nije automatski tajna, ali nema razloga da se bez potrebe objavljuje kompletan izvorni kod i interni komentari.

### DEP-04 — Vite API fallback vodi produkcioni browser na localhost

**Prioritet: P1. Potvrđeno.**

`frontend/src/api/index.ts` koristi fallback `http://localhost:4000/api` kada `VITE_API_URL` nije postavljen. U browseru produkcionog korisnika `localhost` znači računar samog korisnika, ne server aplikacije.

`remoteLogger.ts` ima drugi fallback (`/api`), pa se API pozivi i slanje logova mogu usmeriti na različita mesta.

**Posledica:** deployment sa zaboravljenim `VITE_API_URL` ne radi; browser pokušava da poziva lokalni port korisnika. Logovi mogu otići na drugi origin od poslovnih API zahteva.

**Popravka:** centralizovati API base URL. Za produkciju zahtevati validan `VITE_API_URL` na build-u ili koristiti relativni `/api` iza istog reverse proxy-ja. Ne dozvoliti tihi localhost fallback u production build-u.

### DEP-05 — Backend URL i frontend URL imaju development podrazumevane vrednosti i u produkcionom okruženju

**Prioritet: P1. Potvrđeno.**

`backend/src/config/env.ts` podrazumeva `BACKEND_URL=http://localhost:4000` i `FRONTEND_URL=http://localhost:5173`. Aplikacija može da se pokrene u `NODE_ENV=production` iako nisu postavljeni javni URL-ovi.

**Posledica:** verifikacioni linkovi, emailovi, callback-i ili CORS mogu sadržati `localhost` i postati neupotrebljivi korisnicima.

**Popravka:** `BACKEND_URL` i `FRONTEND_URL` moraju biti obavezni u produkciji; validirati HTTPS i dozvoljene hostname vrednosti. Razvojni fallback držati samo u development/test režimu.

### DEP-06 — Produkcioni proces nema vidljiv uredan HTTP shutdown

**Prioritet: P2. Potrebna runtime provera.**

Prisma handleri zatvaraju konekcije na `SIGTERM`/`SIGINT`, ali `server.ts` ne čuva povratnu vrednost `app.listen()` radi prestanka primanja novih zahteva i čekanja da postojeći završe.

**Posledica:** pri deploy/rolling restart-u mogu se prekinuti aktivne transakcije ili HTTP odgovori, zavisno od platforme.

**Popravka:** čuvati `http.Server`, na `SIGTERM` pozvati `server.close()`, čekati završetak request-a i tek onda zatvoriti Prisma pool; dodati maksimalni graceful-shutdown timeout.

### DEP-07 — Produkcioni migration proces nije definisan

**Prioritet: P1. Ograničenje dostavljenog snapshot-a.**

Backend ima `db:migrate: prisma migrate dev`, a test skripta koristi `prisma db push`. U prikazanom paketu nema produkcione komande ili CI koraka `prisma migrate deploy`, niti su migracioni fajlovi prisutni u dostavljenom isečku.

**Posledica:** izmene `schema.prisma` mogu biti deploy-ovane bez kontrolisanog, verzionisanog i ponovljivog procesa migracije.

**Popravka:** produkcioni deployment mora koristiti committed migracije i `prisma migrate deploy`; `migrate dev` i `db push` nisu produkcioni rollout proces. Proveriti da su migracije usklađene sa postojećom produkcionom bazom pre bilo kakvog deploy-a.

### DEP-08 — ESLint konfiguracija izgleda zastarelo u odnosu na verzije paketa

**Prioritet: P2 / potrebna potvrda.**

U dostavljenom stablu je `.eslintrc.json`, dok frontend koristi ESLint 10, a root paket ESLint 9. Nije prikazan `eslint.config.js` / `eslint.config.mjs` flat config. Novije ESLint verzije podrazumevaju flat config, a legacy konfiguracija može biti ignorisana ili odbijena.

**Popravka:** prebaciti konfiguraciju na flat config, definisati zasebne TypeScript/React konfiguracije za frontend i backend i staviti lint u CI kao obavezan korak.

---

## 4. API i poslovna logika — konkretni bugovi

### API-01 — `GET /api/bookings` vraća pogrešan JSON oblik za frontend

**Prioritet: P0. Potvrđeno.**

- `backend/src/controllers/getBookings.controller.ts:53–56` vraća keširani niz.
- `backend/src/controllers/getBookings.controller.ts:90–100` pravi `ApiBooking[]` i vraća `res.json(mappedBookings)` — direktan niz.
- `frontend/src/api/bookings.ts` očekuje envelope sa `bookings` poljem.
- `frontend/src/hooks/useCalendarData.ts` čita `firstPageEnvelope.bookings`.

**Posledica:** UI može dobiti prazan niz i prikazati kalendar kao da nema rezervacija, iako podaci postoje. Ovo je posebno opasno jer vizuelno izgleda kao slobodan termin.

**Popravka:** dogovoriti i testirati jedan ugovor. Preporučeni oblik:

```json
{
  "bookings": [],
  "nextCursor": null
}
```

Backend mora isti envelope vratiti i iz baze i iz cache-a. Frontend ne treba da nagađa između niza i objekta.

### API-02 — Paginacija je implementirana na frontu, ali je backend ne sprovodi

**Prioritet: P1. Potvrđeno u prikazanim handlerima.**

Frontend prosleđuje `cursor`, `limit`, a hook koristi `limit: 500`; backend `getBookings` ne čita `cursor` ni `limit`, ne radi `take`/`skip` i ne vraća `nextCursor`.

**Posledica:** parametri nemaju efekta. Upit učitava sve odgovarajuće rezervacije bez ograničenja. Sa rastom podataka raste vreme odgovora, potrošnja memorije i veličina odgovora.

**Popravka:** implementirati keyset pagination sa stabilnim sortiranjem (npr. `startDate`, zatim `id`) ili ukloniti paginaciju iz FE dok BE ne postoji. Ne koristiti nestabilni offset za veliki dataset ako se podaci mogu menjati tokom čitanja.

### API-03 — `GET /api/apartments/:id/rates` ima različit odgovor na cache hit i cache miss

**Prioritet: P0/P1. Potvrđeno.**

- Cache grana vraća `{ rates: cachedRates }`.
- Grana koja čita bazu vraća `{ mappedRates }`.
- `frontend/src/api/rates.ts` očekuje `GetRatesServerResponse { rates: ApartmentRateData[] }`.

**Posledica:** prvi poziv posle invalidacije može vratiti `rates === undefined`, dok refresh ili sledeći poziv iz cache-a radi. Funkcionalnost se menja u zavisnosti od stanja keša.

**Popravka:** oba puta moraju vraćati identičan DTO: `res.json({ rates: mappedRates })`. Dodati test koji proverava prvi i drugi poziv, ne samo cache hit.

### API-04 — Odobravanje rezervacionog zahteva ne prolazi validaciju

**Prioritet: P0. Potvrđeno.**

- Frontend `approveBookingRequest()` šalje samo `{ requestId }`.
- `backend/src/validators/booking.validator.ts` definiše `conditionalCreateSchema` sa obaveznim `requestId`, `guest` i `email`.
- `validateConditionalCreate` preusmerava svaki payload sa `requestId` na tu šemu.
- Kontroler odobrava zahtev koristeći podatke iz `ReservationRequest` reda, pa dodatni `guest` i `email` nisu potrebni sa klijenta.

**Posledica:** UI poziv za odobravanje biva odbijen sa HTTP 400 pre ulaska u kontroler.

**Popravka:** approval input treba da sadrži samo `requestId` i eventualno `capacity` ako je to dozvoljena admin izmena. Ime, email, telefon i datume uzimati isključivo iz sačuvanog zahteva u bazi; ne prihvatati klijentsko prepisivanje tih podataka.

### API-05 — PATCH sezonske cene validira `params` iz tela zahteva i time odbija svaki poziv

**Prioritet: P1. Potvrđeno.**

- `updateApartmentRateSchema` sadrži `{ params: { id }, body: { price } }`.
- `validateBody()` proverava ugnježdeni `body` i poziva šemu sa `{ body: req.body }`.
- Middleware nikada ne dodaje `req.params` u objekat koji prosleđuje validatoru.
- Ruta `/rates/:id` prosleđuje `validateBody(updateApartmentRateSchema)`.

**Posledica:** šema traži `params.id`, ali ga ne dobija; PATCH za izmenu cene ne može proći validaciju.

**Popravka:** odvojiti `validateBody` i `validateParams`, ili napraviti šemu koja validira samo telo `{ price }`, a `id` zasebno proveriti u param validatoru. Nemojte praviti middleware koji implicitno pogađa strukturu šeme.

### API-06 — Vraćanje otkazane rezervacije u `CONFIRMED` zaobilazi proveru preklapanja

**Prioritet: P0 — direktno narušavanje integriteta rezervacija. Potvrđeno.**

`updateBooking` proverava konflikt samo kada je `startDate` ili `endDate` promenjen. `status` se može promeniti zasebno. Zbog toga PATCH:

```json
{ "status": "CONFIRMED" }
```

može aktivirati prethodno otkazanu rezervaciju bez provere da li je njen stari termin u međuvremenu zauzet drugom potvrđenom rezervacijom.

**Posledica:** dve `CONFIRMED` rezervacije mogu zauzimati isti apartman i termin.

**Popravka:** svaki prelaz čiji je konačni status `CONFIRMED` mora unutar iste transakcije da proveri konflikt, dužinu boravka i cenu. Provera mora biti pod istim lock-om, uz dodatnu zaštitu na nivou PostgreSQL-a (videti DB-02).

### API-07 — Kreiranje rezervacije i zahteva prihvata soft-deleted apartman

**Prioritet: P1. Potvrđeno.**

`deleteApartment` postavlja `isDeleted: true`, a javni read endpointi filtriraju `isDeleted: false`. Međutim, write putanje u `createBooking.controller.ts` i `guestRequests.controller.ts` zaključavaju apartman samo po `id` i ne proveravaju `isDeleted`.

**Posledica:** ako se zna ID, moguće je poslati zahtev ili pokušati rezervaciju nad apartmanom koji je uklonjen iz javnog prikaza.

**Popravka:** u transakciji zaključavati samo `WHERE id = ... AND "isDeleted" = false`; ako red nije pronađen, vratiti 404/409. Isto proveriti pri odobravanju već verifikovanog zahteva.

### API-08 — Detalj apartmana ostaje zastareo u kešu posle promene/brisanja

**Prioritet: P2. Potvrđeno.**

`getApartmentById` kešira zasebne ključeve `apartment:<id>:auth` i `apartment:<id>:anon`. `updateApartment` i `deleteApartment` brišu globalni `APARTMENTS` ključ, ali ne pozivaju postojeći `invalidateApartmentCache(id)` za detalj apartmana.

**Posledica:** promenjen naziv/opis ili soft-deleted apartman može se vraćati iz starog detaljnog keša još do 30 minuta.

**Popravka:** posle svake mutacije apartmana pozvati jedinstveni `invalidateApartmentCache(id)`, koji briše sve detaljne varijante i povezane rate cache ključeve.

### API-09 — Javni korisnik može tražiti `status=CANCELLED`

**Prioritet: P2. Potvrđeno.**

`getBookings` za javnog korisnika prihvata `status=CANCELLED` i postavlja `where.status = CANCELLED`. Podrazumevani filter `CONFIRMED` primenjuje se samo kada status nije prosleđen. DTO maskira PII, ali javni endpoint i dalje može otkriti identifikatore, apartmane i datumske raspone otkazanih rezervacija.

**Popravka:** za anoniman pristup uvek prisiliti `status=CONFIRMED`; ne verovati query parametru za proširenje dozvoljenih podataka.

### API-10 — Uloga VIEWER se tretira kao potpuni privilegovani korisnik za PII

**Prioritet: P2 — zavisi od nameravanog poslovnog pravila.**

`getBookings` računa `isAdmin = Boolean(req.user)`, pa svaki prijavljen korisnik dobija pun DTO, ne samo ADMIN. `getApartmentById` takođe tretira ADMIN i VIEWER jednako privilegovano. Ako je namera da VIEWER vidi samo kalendar ili ograničene detalje, to je preširok pristup.

**Popravka:** definisati matriks prava po roli i proveravati konkretno `req.user.role === 'ADMIN'` za podatke koji uključuju gostovo ime, email, telefon, cenu i kapacitet. Ako VIEWER svesno ima pun pristup, dokumentovati to kao eksplicitnu politiku i testirati je.

### API-11 — Putanja za detalj apartmana ne koristi `optionalAuth`

**Prioritet: P2. Potvrđeno u prikazanoj ruti.**

Kontroler `getApartmentById` pravi razliku između privilegovanog i anonimnog korisnika na osnovu `req.user`, ali ruta u `apartmentsRoutes.ts` nema `optionalAuth` middleware. Zato `req.user` ostaje prazan i detaljni endpoint u praksi uvek vraća anonimizovane podatke, čak i kada je pozivalac prijavljen.

**Popravka:** ili dodati `optionalAuth` na javni GET detalja i jasno definisati role, ili ukloniti nedostižnu granu i ne obećavati prijavljenom adminu drugačiji odgovor.

### API-12 — `notifyGuest` i `apartmentId` prihvataju se u update šemi, ali se ignorišu

**Prioritet: P2. Potvrđeno.**

`updateBookingSchema` prihvata `apartmentId` i `notifyGuest`, ali `updateBooking` ne koristi nijedno od tih polja. Frontend šalje `notifyGuest`, ali se ne šalje email izmene; premeštanje rezervacije na drugi apartman se ne izvršava.

**Posledica:** UI/API mogu potvrditi operaciju ili ponuditi opciju koja nema efekta.

**Popravka:** ukloniti neimplementirana polja iz šeme i frontend payload-a, ili implementirati celokupan transfer rezervacije (nova provera konflikta, cene, lock oba apartmana, eventualno notifikacija). `notifyGuest` mora imati jasno definisan poslovni efekat.

### API-13 — Promena statusa kroz PATCH ne koristi isti email tok kao otkazivanje kroz DELETE

**Prioritet: P2. Potvrđeno u prikazanim handlerima.**

DELETE otkazuje rezervaciju i šalje email. PATCH dozvoljava `status: CANCELLED`, ali ne koristi isti cancellation email tok. Postoji i servisna funkcionalnost za izmenu rezervacije koja nije povezana sa svim očekivanim tokovima.

**Posledica:** ista poslovna promena ima različite sporedne efekte u zavisnosti od endpointa.

**Popravka:** imati jednu domensku komandu `cancelBooking()` koju koriste i PATCH i DELETE, ili onemogućiti promenu statusa preko PATCH-a. Event/outbox zapis treba kreirati u istoj transakciji.

### API-14 — Kreiranje naziva apartmana može prihvatiti samo razmake

**Prioritet: P2. Potvrđeno po redosledu transformacije.**

`createApartmentSchema` radi `.min(2)` pre `.trim()`, a kontroler zatim upisuje `name.trim()`. Vrednost sastavljena od dva ili više razmaka prolazi `.min(2)`, pa se u bazu može upisati prazan naziv.

**Popravka:** prvo `.trim()`, pa `.min(2)`, uz DB ograničenje da naziv ne bude prazan.

### API-15 — `guest` i `email` se proveravaju pre trim normalizacije

**Prioritet: P2.**

U shared validatorima ime/email se prvo proveravaju po dužini/formatu, a zatim trimuju. Ime od samo razmaka može proći dužinu, pa se transformisati u prazan string. Email sa vodećim/završnim razmacima može biti odbijen iako je posle trimovanja validan.

**Popravka:** `.trim()` pre `.min()` / `.email()`, a za email zatim `.toLowerCase()`. Dodati test za whitespace-only i razmake oko email adrese.

### API-16 — Verifikacija email tokena nije atomska i GET endpoint ima sporedni efekat

**Prioritet: P1. Potvrđeno iz toka; race treba dokazati integracionim testom.**

`guestRequests.controller.ts` prvo čita i proverava status/token/expiry, a potom tek ulazi u transakciju i ažurira zahtev. Update nije uslovljen istim tokenom, statusom i rokom važenja unutar jedne atomske operacije.

**Mogući scenario:** dva paralelna poziva prođu početnu proveru istog `PENDING_EMAIL` tokena; prvi promeni status, a drugi i dalje nastavi na osnovu zastarelog rezultata i ponovi sporedne efekte (npr. notifikaciju adminu). Slično, status/expiry se mogu promeniti između provere i mutacije.

Dodatno, verifikacija se obavlja kroz GET link koji menja stanje i šalje dalje notifikacije. Email security skeneri često automatski otvaraju linkove, pa mogu potrošiti token pre nego što gost klikne.

**Popravka:** GET treba samo da prikaže landing stranicu. Potvrdu izvršiti eksplicitnim POST zahtevom. U transakciji upotrebiti uslovni `updateMany` nad `id`, `emailToken`, `status='PENDING_EMAIL'` i `expiresAt > now`, pa prihvatiti samo `count === 1`. Token odmah obrisati nakon uspešne potrošnje.

### API-17 — `SELECT ... FOR UPDATE` se poziva preko `$executeRaw`

**Prioritet: P2. Potrebna runtime provera.**

U `guestRequests.controller.ts` se `SELECT id ... FOR UPDATE` poziva kroz Prisma `$executeRaw`, koji je namenjen izvršavanju SQL naredbi bez vraćanja redova; za SELECT koristiti `$queryRaw`. Drugi kontroleri za isti obrazac koriste `$queryRaw`.

**Posledica:** nejasno i neujednačeno ponašanje Prisma adaptera, kao i rizik da se rezultat/lock ne obrađuje onako kako se očekuje.

**Popravka:** zameniti sa `$queryRaw<...[]>`, proveriti da je poziv unutar iste interaktivne transakcije i dodati paralelni test.

### API-18 — Rate blokovi se mogu preklopiti pod konkurentnim upisima

**Prioritet: P1. Potvrđeno da nedostaje transakcioni lock/DB constraint.**

`rates.controller.ts` radi `findFirst` za preklapanje, a zatim zaseban `create`. Dva admin zahteva u isto vreme mogu oba videti da nema konflikta i oba ubaciti preklapajuće redove za isti apartman i kapacitet.

**Posledica:** obračun cene može da pronađe više mogućih tarifa i izabere jednu na osnovu redosleda, bez jasnog poslovnog pravila.

**Popravka:** zaključati red apartmana i proveriti konflikt unutar iste transakcije, a zatim dodati PostgreSQL exclusion constraint za `apartmentId + capacity + daterange(startDate,endDate,'[)')`.

### API-19 — UI tvrdi da postoji podrazumevana cena, ali shared obračun odbija nedostajuću tarifu

**Prioritet: P1 za poslovnu logiku. Potvrđeno.**

`ApartmentRatesManager.tsx` prikazuje poruku da se koristi podrazumevani cenovnik kada nema konfigurisanih sezonskih cena. `shared/pricing.ts` međutim prekida obračun sa `PRICING_FAILED` kada ijedna noć nema odgovarajuću tarifu za kapacitet.

**Posledica:** korisnik vidi obećanje da je rezervacija moguća po podrazumevanoj ceni, a server je odbije sa 422.

**Popravka:** ili zaista implementirati default rate kao pravilo na serverskoj/shared strani i jasno ga prikazati, ili promeniti UI poruku u „Nije moguće rezervisati dok se ne unese sezonska cena“.

### API-20 — Finansijski obračun koristi JS `Number` za iznos iz Prisma Decimal

**Prioritet: P2.**

Cene su u bazi `Decimal(10,2)`, ali se u delovima API/obračuna prevode u JavaScript `Number`. `Number` je IEEE-754 floating point i nije idealna osnova za sabiranje novca.

**Popravka:** obračun raditi u integer minor units (centi) ili Decimal biblioteci. Definisati JSON ugovor za cenu (npr. `priceCents: number` ili decimal-string) i ne mešati implicitno Decimal i floating point.

---

## 5. Datumi i vreme — forenzički pregled i preporučeni jedinstveni ugovor

Ovo je najvažniji deo zahteva jer trenutno postoji zdrava osnova, ali više paralelnih reprezentacija.

### 5.1 Šta je već dobro i treba sačuvati

`shared/dates.ts` uvodi brendirani `YMDString`, tj. kalendarski datum u formatu `YYYY-MM-DD`.

Pozitivne tačke:

- `parseYMDString()` odbija vrednosti koje nisu string `YYYY-MM-DD` i proverava stvarni kalendarski datum.
- `nightsBetween()` koristi razliku UTC kalendarskih dana, pa broj noćenja ne zavisi od 23/25-časovnih DST dana.
- `addDaysYMD()` pomera kalendarski datum preko UTC računanja.
- `intervalsOverlap()` koristi ispravan poluotvoreni interval `[startDate, endDate)`. Rezervacija koja se završava 10. juna ne sukobljava se sa narednom koja počinje 10. juna.
- `todayYMD()` koristi `Europe/Belgrade` kao podrazumevanu vremensku zonu objekta, što je ispravno ako je to poslovna politika objekta.
- `formatDisplayDate()` fiksira formatiranje u `UTC`, što je ispravan pristup za date-only vrednost.
- `ymdDateField()` u shared Zod validatorima odbija ISO timestamp-ove i vraća `YMDString`.
- Prisma modeli za `Booking`, `ReservationRequest` i `ApartmentRate` koriste `DateTime @db.Date`, što u PostgreSQL-u odgovara kalendarskom `DATE`, a ne timestamp-u.

**Zaključak:** ne treba pretvarati rezervacione datume u UTC timestamp kroz ceo sistem. Datum dolaska/odlaska nije trenutak u vremenu, nego kalendarski datum u poslovnom kalendaru.

### 5.2 Trenutni put datuma kroz sistem

| Sloj | Trenutno stanje | Ocena |
|---|---|---|
| Frontend forme | Uglavnom string `YYYY-MM-DD` | Dobro, ali API tipovi su često običan `string` |
| Shared domen | Brendirani `YMDString` | Dobro |
| Zod validacija | `ymdDateField()` proverava format i realan datum | Dobro |
| Backend kontroleri | Koriste YMD i `dateOnlyToPrismaDate()` | Uglavnom dobro |
| Prisma/DB | `DateTime @db.Date` | Dobro za date-only polja |
| Prisma read adapter | `Date` -> `toISOString().slice(0,10)` | Jedino mesto konverzije je dobro, ali runtime ponašanje treba testirati |
| Frontend formatiranje | Uglavnom `formatDisplayDate`, ali `ApartmentRatesManager` radi `new Date(ymd)` | Bug u nekim zonama |
| API klijent | `String(...).slice(0,10)` i `Date|string` helper | Narušava strogi ugovor |
| Vremenski instanti | ISO stringovi iz `toISOString`, DB timestamp bez eksplicitnog timestamptz | Potrebno unificirati |

### DATE-01 — Date-only vrednost pretvara se u lokalni `Date` u cenovniku

**Prioritet: P1. Potvrđeno.**

`frontend/src/components/ApartmentRatesManager.tsx` koristi:

```ts
format(new Date(rate.startDate), 'dd.MM.yyyy')
```

String `YYYY-MM-DD` se u JavaScript-u parsira kao UTC ponoć. `date-fns/format()` ga zatim prikazuje u lokalnoj vremenskoj zoni browsera. U zonama zapadno od UTC (npr. `America/Los_Angeles`) UTC ponoć je prethodnog lokalnog dana, pa korisnik može videti pogrešan datum.

**Popravka:** svuda koristiti `formatDisplayDate(parseYMDString(value))`, odnosno formatirati kalendarski datum u UTC. Pretražiti i ukloniti svaki `new Date(ymd)` i `format(new Date(dateOnly))`.

### DATE-02 — Frontend API tiho odseca sve posle prvih 10 karaktera

**Prioritet: P1. Potvrđeno.**

`frontend/src/api/bookings.ts` koristi `String(payload.startDate).slice(0, 10)` i isto za `endDate`. To prihvata i pogrešne oblike (`2026-08-10T23:00:00Z`, proizvoljan string koji počinje datumom, pa i objekat koji se stringifikuje u neočekivan oblik) umesto da strogo odbije ugovor.

**Popravka:** tip payload-a mora biti `YMDString`, a vrednost se šalje direktno. Validacija se radi pri kreiranju vrednosti/na granici forme, ne uklanjanjem karaktera.

### DATE-03 — Helper koji prima `Date | string` može pomeriti dan

**Prioritet: P1. Potvrđeno kao rizik u kodu.**

`toYMDSafe(Date|string)` koristi `toISOString().slice(0,10)`. Ako UI napravi `new Date(2026, 0, 1)` u UTC+ zoni, lokalna ponoć je prethodni UTC datum; `toISOString()` može vratiti prethodni kalendarski dan.

**Popravka:** ukloniti podršku za `Date` u date-only API tipu. Za rezervacione datume koristiti samo `YMDString`. Ako komponenta date picker-a vraća `Date`, izvući lokalne calendar delove (godina/mesec/dan) na kontrolisanoj granici, ne koristiti `toISOString()`.

### DATE-04 — Frontend i backend samostalno računaju „danas“

**Prioritet: P2. Arhitektonski rizik.**

`todayYMD()` se poziva i na frontend-u i na backend-u. Oba koriste `Europe/Belgrade`, što je dobro, ali satovi/browser/server mogu biti neusaglašeni. Oko ponoći ili kod razlike u sistemskom satu UI može prihvatiti datum koji backend odbije ili obrnuto.

**Popravka:** backend je autoritativan za validaciju. Frontend koristi istu shared funkciju radi UX-a, ali `GET /api/meta` ili response health/config može vratiti `propertyTimeZone` i `todayYMD` koji važe za poslovni sistem. API odbijanje prikazati kao normalnu serversku validacionu grešku, a ne kao neočekivani crash.

### DATE-05 — Timestamp polja nisu eksplicitno `TIMESTAMPTZ`

**Prioritet: P1. Potvrđeno u Prisma šemi, stvarni SQL tip treba potvrditi migracijom.**

`Booking.createdAt/updatedAt`, `ReservationRequest.expiresAt/createdAt/updatedAt`, `Apartment.deletedAt/createdAt/updatedAt` i korisnički timestamp-i su `DateTime` bez `@db.Timestamptz(...)`. Za događaje koji predstavljaju stvarni trenutak (`createdAt`, `expiresAt`, `updatedAt`, `deletedAt`) eksplicitni PostgreSQL `TIMESTAMPTZ` je jasniji i bezbedniji ugovor.

**Popravka:** koristiti npr. `DateTime @default(now()) @db.Timestamptz(3)` i nullable `DateTime? @db.Timestamptz(3)` za instant polja, uz migraciju i test postojećih podataka. Ne menjati `startDate`/`endDate` — oni treba da ostanu `@db.Date`.

### DATE-06 — PrismaPg `DATE` round-trip mora biti testiran u više `TZ` okruženja

**Prioritet: P1 pre release-a; status je „potrebna runtime verifikacija“.**

`dateOnlyToPrismaDate()` pravi UTC ponoć, a `prismaDateToDateOnly()` izdvaja ISO UTC dan. Ovo je dobar adapter ako PrismaPg/pg dosledno šalje i prima PostgreSQL DATE kao istu referentnu vrednost.

Međutim, bez pokretanja PostgreSQL-a i baš korišćene verzije `@prisma/adapter-pg` ne može se potvrditi da nema parser/session timezone pomaka u realnom deployment-u.

**Popravka/test:** u CI pokrenuti PostgreSQL container, postaviti DB session timezone različito od Node `TZ` i proveriti `DATE` insert/read round-trip. Test mora da prođe za sve sledeće kombinacije Node `TZ` i DB `TimeZone`.

### DATE-07 — `Date.UTC` specijalno tretira godine 0000–0099

**Prioritet: P3.**

U JavaScript-u `Date.UTC(year, ...)` za godine 0–99 primenjuje istorijsko pomeranje na 1900–1999. `parseYMDString()` zato neće pravilno prihvatati najranije četiri-cifrene godine. Za rezervacioni domen ovo je verovatno izvan podržanog raspona, ali treba definisati minimalnu poslovnu godinu ili koristiti bezbednu konstrukciju.

---

## 6. Predloženi jedinstveni model datuma i vremena

Cilj: **jedna semantika za svaki tip podatka**, bez nepotrebnog prebacivanja `string -> Date -> string -> Date` kroz slojeve.

### 6.1 Tri različite vrste vremena — ne mešati ih

1. **Kalendarski datum (`DATE`)** — `startDate`, `endDate` i datumi sezonskih cena. Nema vremensku zonu i ne predstavlja instant.
2. **Instant (`TIMESTAMPTZ`)** — `createdAt`, `updatedAt`, `expiresAt`, `deletedAt`, vreme slanja/obrade. Uvek jedan trenutak na vremenskoj liniji.
3. **Lokalno vreme objekta (`Europe/Belgrade`)** — check-in 14:00 i check-out 10:00. To je lokalno pravilo objekta, ne vreme browsera korisnika.

**Nikad ne predstavljati `2026-08-10` kao `2026-08-10T00:00:00.000Z` u API-ju za rezervaciju.** Time se semantički mešaju datum i instant.

### 6.2 Kanonski ugovor

| Polje / pojam | Tip u TypeScript domenu | JSON API | PostgreSQL |
|---|---|---|---|
| Datum dolaska/odlaska | `YMDString` | `"YYYY-MM-DD"` | `DATE` |
| Period sezonske cene | `YMDString` | `"YYYY-MM-DD"` | `DATE` |
| Kreiranje/ažuriranje | `Date` samo u server runtime-u | ISO-8601 UTC string sa `Z` | `TIMESTAMPTZ(3)` |
| Istek verifikacionog linka | `Date` samo u server runtime-u | ISO-8601 UTC string sa `Z` | `TIMESTAMPTZ(3)` |
| Check-in/out sat | string `HH:mm` + IANA zona objekta | `14:00`, `10:00`, `Europe/Belgrade` | čuvati kao poslovno pravilo (`TIME` + zona konfiguracije) ili konfiguraciju objekta |

API response DTO za rezervacije treba svuda da koristi `YMDString`, ne Prisma `Date` objekat.

### 6.3 Jedino mesto za DATE konverziju

Postojeći `backend/src/config/persistance/dateAdapter.ts` treba da ostane **jedina Prisma granica**. Svi kontroleri treba da rade sa `YMDString` i da konvertuju tek u Prisma query/write.

Primer principa:

```ts
// API -> domen (Zod je već uradio validaciju)
const startDate: YMDString = parsed.startDate;

// domen -> Prisma DATE (samo na DB granici)
const dbStartDate = dateOnlyToPrismaDate(startDate);

// Prisma DATE -> domen (odmah posle čitanja)
const dtoStartDate: YMDString = prismaDateToDateOnly(row.startDate);

// domen -> API
res.json({ startDate: dtoStartDate });
```

**Zabraniti/ukloniti iz date-only putanje:**

- `new Date(ymdString)`;
- `toISOString().slice(0, 10)` van adaptera;
- `String(date).slice(0, 10)`;
- `Date | string` union za `startDate/endDate`;
- `as YMDString` bez `parseYMDString()` ili proverene Zod transformacije;
- `z.coerce.date()` za `DATE` rezervacije.

### 6.4 Stroži API tipovi

U `frontend/src/api/bookings.ts`, `frontend/src/api/rates.ts`, shared payload tipovima i UI hook-ovima koristiti:

```ts
import type { YMDString } from '../../shared/dates';

interface CreateBookingPayload {
  apartmentId: string;
  guest: string;
  email: string;
  startDate: YMDString;
  endDate: YMDString;
  capacity: number;
}

interface CreateRatePayload {
  apartmentId: string;
  startDate: YMDString;
  endDate: YMDString;
  price: number;
  capacity: number;
}
```

Ako HTML date input vrati običan string, validirati ga jednom preko `parseYMDString()` na granici UI forme. Ne koristiti type assertion kao zamenu validaciji.

### 6.5 PostgreSQL šema — DATE za intervale, TIMESTAMPTZ za instants

Zadržati:

```prisma
model Booking {
  startDate DateTime @db.Date
  endDate   DateTime @db.Date
}

model ReservationRequest {
  startDate DateTime @db.Date
  endDate   DateTime @db.Date
}

model ApartmentRate {
  startDate DateTime @db.Date
  endDate   DateTime @db.Date
}
```

Preporučena promena za instants (primer):

```prisma
createdAt DateTime @default(now()) @db.Timestamptz(3)
updatedAt DateTime @updatedAt @db.Timestamptz(3)
expiresAt DateTime @db.Timestamptz(3)
deletedAt DateTime? @db.Timestamptz(3)
```

Isto pravilo primeniti na sve modele sa timestamp-om. Za postojeću bazu napraviti pregled migracije, proveriti kako su vrednosti do sada tumačene i ne izvršavati migraciju konverzije bez backup-a i staging testa.

### 6.6 Vremenske zone i check-in/check-out

- Vremenska zona objekta treba da bude eksplicitna konfiguracija (`Europe/Belgrade`), po mogućnosti na `Apartment` nivou ako aplikacija može upravljati objektima u različitim državama.
- Dostupnost i „danas“ računati prema zoni objekta, a ne zoni računara gosta.
- `14:00` i `10:00` su zidno vreme u zoni objekta. Ne konvertovati ih u UTC dok ne postoji stvarna potreba da se napravi instant (npr. calendar event, check-in reminder).
- Ako se lokalno vreme pretvara u instant oko DST prelaza, mora postojati jasna politika za nepostojeće/dvosmislene sate. Koristiti Temporal (kada bude standardno dostupan u runtime-u) ili biblioteku koja eksplicitno radi sa IANA zonama, a ne ručno dodavati/oduzimati offset.
- U trenutnom sistemu noćenja su razlike kalendarskih dana, tako da DST ne sme menjati broj noćenja.

### 6.7 Test matrica za datume

Obavezni testovi:

| Test | Očekivanje |
|---|---|
| `2028-02-29` | validan prestupni datum |
| `2027-02-29` | odbijen |
| `2027-02-31` | odbijen |
| `2027-13-01` | odbijen |
| `2027-06-10T00:00:00Z` | odbijen za date-only API |
| dolazak `2027-06-10`, odlazak `2027-06-11` | tačno 1 noćenje |
| rezervacije `[10,15)` i `[15,18)` | nema konflikta |
| rezervacije `[10,15)` i `[14,18)` | postoji konflikt |
| prelazak DST proleće/jesen | broj kalendarskih noćenja ostaje tačan |
| browser `TZ=America/Los_Angeles` | prikaz `YYYY-MM-DD` ostaje isti datum |
| browser `TZ=Pacific/Kiritimati` | prikaz ostaje isti datum |
| Node `TZ=UTC`, `Europe/Belgrade`, `America/Los_Angeles` | isti YMD round-trip |
| PostgreSQL session `TimeZone=UTC` i druga zona | `DATE` se čita kao isti `YMDString` |
| instants sa `Z` | isti timestamp nezavisno od Node/DB session TZ |
| datum oko ponoći u `Europe/Belgrade` | backend i frontend meta datum usklađeni |

CI treba da pokrene date suite najmanje u `UTC`, `Europe/Belgrade`, `America/Los_Angeles` i `Pacific/Kiritimati`.

---

## 7. Bezbednost — red-team pregled

Ovaj odeljak opisuje test scenarije za sopstveno staging okruženje. Nije izvršen napad na živu aplikaciju.

### SEC-01 — Rate limiter za logove zapravo ograničava ceo API

**Prioritet: P1 — availability / lako izazivanje blokade. Potvrđeno.**

`server.ts` montira:

```ts
app.use('/api', logLimiter, logRouter);
```

`logLimiter` je podešen na 30 zahteva/min po IP-u u produkciji. Pošto middleware prvo prolazi kroz svaki `/api/...` zahtev, a `logRouter` za poslovne putanje samo prosledi dalje, isti limit važi i za rezervacije, apartmane, autentikaciju i ostale API endpoint-e.

**Red-team scenario:** sa jedne javne IP adrese ili iza zajedničkog NAT-a poslati više od 30 običnih API poziva u minutu. Može se aktivirati 429 limit i blokirati legitimni korisnici koji dele IP (porodica, hotel, mobilni operator, kancelarija).

**Popravka:** montirati limiter samo na `/api/logs`, npr. `app.use('/api/logs', logLimiter, logRouter)` uz proveru da router putanje odgovaraju. Dodati poseban razuman globalni API limit, ali ne mešati ga sa limitom logova.

### SEC-02 — Globalni identity-aware limiter se izvršava pre autentikacije

**Prioritet: P2. Potvrđeno redosledom middleware-a.**

`globalApiRateLimiter` je registrovan pre auth ruta/middleware-a. U tom trenutku `req.user` još nije popunjen, pa se key funkcija koja očekuje identitet praktično svodi na IP za većinu zahteva. Komentar da prati autentifikovane korisnike po `userId` nije tačan za ovaj redosled.

**Popravka:** ako je limit po korisniku potreban, stavljati ga posle auth middleware-a na privatne rute; zadržati poseban IP limiter za javne rute. `express-rate-limit` store je lokalni memory store, pa više instanci zahteva Redis/shared store.

### SEC-03 — Login limiter je slabiji od komentara i ne koristi definisani stroži limiter

**Prioritet: P1/P2. Potvrđeno.**

Komentar navodi 15 pokušaja/15 minuta, ali `loginLimiter` koristi 30 u produkciji. U `rateLimiterMiddleware.ts` postoji `sensitiveAuthRateLimiter` sa strožim limitom, ali prikazana login ruta koristi `loginLimiter`.

**Popravka:** povezati login sa strožim limiterom, kombinovati IP i normalizovani account key, uvesti progresivno usporavanje i monitoring. Ne zaključavati nalog trajno na osnovu samo IP-a ili neproverenog korisničkog unosa.

### SEC-04 — HTTPS redirect zavisi od neproverenog Host header-a

**Prioritet: P1. Potvrđeno.**

`server.ts` kreira redirect preko `https://${req.get('host')}${req.originalUrl}`. Host header dolazi iz zahteva i nije provereno da je to kanonski domen aplikacije.

**Red-team scenario u izolovanom staging-u:** poslati HTTP zahtev sa `Host: attacker.example` i `X-Forwarded-Proto: http`. Ako aplikacija vidi zahtev kao nesiguran, Location može biti formiran sa hostom koji je napadač dostavio.

**Popravka:** koristiti `env.BACKEND_URL` kao kanonski host ili strogu allowlist hostova. Proveriti `trust proxy` sa stvarnom infrastrukturom — pogrešan broj proxy hop-ova može omogućiti spoofovanje `X-Forwarded-*` zaglavlja.

### SEC-05 — CORS se koristi kao zaštita od ne-browser klijenata

**Prioritet: P2. Potvrđeno.**

U produkciji se odbija zahtev bez `Origin` zaglavlja. To može blokirati legitimne health check-ove, Postman, server-to-server pozive i druge integracije, a nije bezbednosna granica: curl/skripta može poslati lažni `Origin` header. CORS štiti browser od čitanja cross-origin odgovora; ne autentifikuje pozivaoca.

Uz to, `allowedOrigins` uključuje `localhost:5173` i `127.0.0.1:5173` i u produkciji.

**Popravka:** CORS allowlist koristiti samo za browser origin kontrolu. U produkciji izbaciti dev origin-e. Ne zahtevati `Origin` kao dokaz identiteta. Privatne operacije moraju se štititi auth/role/CSRF kontrolama.

### SEC-06 — Potrebna je eksplicitna CSRF/Origin zaštita za cookie autentikaciju

**Prioritet: P1/P2 — zavisi od domena i proxy arhitekture.**

Login koristi dobre postavke: `HttpOnly`, `Secure` u produkciji i `SameSite: 'strict'`. To je pozitivan osnov. Ipak, aplikacija koristi cookie za autentikaciju i šalje zahteve sa credentials. SameSite Strict značajno pomaže, ali ne treba da bude jedina zaštita ako se API/frontend nalaze na različitim subdomenima ili ako postoji drugi „same-site“ origin koji nije potpuno pouzdan.

**Popravka:** na mutacijama validirati `Origin`/`Referer` u odnosu na tačan frontend origin ili uvesti CSRF token. Definisati CORS i cookie domain/path politiku zajedno, kroz testove stvarnog deployment domena.

### SEC-07 — Logout može prijaviti uspeh iako token nije opozvan

**Prioritet: P1/P2. Potvrđeno.**

`logout` pokušava da uveća `tokenVersion`; ako DB update padne, grešku samo loguje, briše browser cookie i vraća uspešan logout odgovor.

**Posledica:** kopija ukradenog JWT-a može ostati važeća do isteka tokena (dva sata u prikazanoj konfiguraciji). Brisanje cookie-ja utiče samo na klijentski browser, ne na kopiju tokena.

**Popravka:** logout ne sme lažno da obeća revokaciju. Uvesti pouzdan server-side revoke mehanizam (npr. Redis/DB session jti denylist) ili jasno tretirati DB failure kao neuspešnu revokaciju i alarmirati. Testirati i više backend instanci zbog lokalnog cache-a.

### SEC-08 — Session cache i rate-limit cache su lokalni po procesu

**Prioritet: P1 kod multi-instance deployment-a; P2 za single instance.**

`appCache` i `express-rate-limit` koriste memoriju jednog Node procesa. U više replika svaki proces ima svoje limite i session cache. Logout ili promena role na instanci A ne mora odmah invalidirati cache na instanci B.

**Posledica:** neujednačena revokacija/prava do isteka TTL-a i limit koji se efektivno množi brojem replika.

**Popravka:** koristiti Redis ili drugi deljeni store za session/token revocation, rate limits i cache ključeve koje mora invalidirati više instanci. Ako je sistem namerno single-instance, to eksplicitno dokumentovati kao deployment ograničenje.

### SEC-09 — Frontend remote logger šalje ceo `window.location.href`

**Prioritet: P1/P2. Potvrđeno.**

`remoteLogger.ts` šalje `window.location.href`. Query string može sadržati verifikacioni token, identifikator, email ili drugi osetljiv podatak. Komentar u kodu upozorava da query parametre treba filtrirati, ali implementacija šalje ceo URL.

**Popravka:** slati `window.location.origin + window.location.pathname` bez query/hash; scrub-ovati `errorDetails`, Authorization/cookie/PII polja pre slanja.

### SEC-10 — Logging čuva lične podatke i telo zahteva

**Prioritet: P1/P2. Potvrđeno.**

Pojedini debug logovi prosleđuju ceo `req.body`, uključujući ime gosta, email i telefon. Login loguje email. Pino konfiguracija u dostavljenom snapshot-u ne prikazuje redaction pravila.

**Posledica:** produkcioni logovi mogu postati dodatna baza ličnih podataka i potencijalno čuvati vrednosti koje nisu potrebne za dijagnostiku.

**Popravka:** logovati ID-jeve, status, trajanje i sanitizovan kontekst; PII polja redigovati kroz Pino `redact`; definisati rok retencije i pristup logovima.

### SEC-11 — Backup sadrži emailToken i lične podatke, a nije vidljiva enkripcija

**Prioritet: P1. Potvrđeno da se polja uključuju; enkripcija nije prikazana.**

`backupCreation.ts` izveze pune rezervacije i zahteve. JSON backup uključuje sve scalar kolone, uključujući `emailToken`, a Excel export uključuje ime, email i telefon. U prikazanoj implementaciji nije vidljiva enkripcija backup fajla. Folder se inicijalno pravi sa restriktivnim mode-om ako ne postoji, ali putanja koja već postoji se ne proverava u potpunosti; naknadni `mkdir` ne zadaje eksplicitni mode.

**Posledica:** backup je koncentrisana meta. Email verifikacioni token je bearer vrednost, pa njegovo kopiranje može omogućiti aktiviranje verifikacije dok je token važeći.

**Popravka:** iz backup-a izostaviti/anonimizovati `emailToken`, šifrovati backup envelope/key-management rešenjem, postaviti eksplicitne dozvole, off-site kopiju i audit pristupa. Proveravati vlasnika i mode postojećeg foldera.

### SEC-12 — Puni backup se pokreće nakon svake izmene rezervacije

**Prioritet: P1 za availability. Potvrđeno.**

Kreiranje, izmena i otkazivanje pozivaju `runCombinedBackup()` kao fire-and-forget. Ta funkcija izvozi kompletne podatke rezervacija i zahteva u JSON i Excel, a cron radi i periodično.

**Red-team scenarijo:** serija legitimnih admin izmena ili kompromitovan admin nalog može pokrenuti mnogo skupih punih export-a paralelno. To može povećati DB load, CPU, memoriju i disk I/O; fire-and-forget znači da request ne čeka završetak, pa nema prirodnog back-pressure-a.

**Popravka:** backup treba da bude zakazan/queue-ovan, uz single-flight lock, maksimalno jedan posao u datom trenutku, rate limit i odvojeni worker. Dnevni snapshot plus WAL/PITR ili inkrementalni backup je bolji od potpunog export-a nakon svakog CRUD događaja.

### SEC-13 — Putanja backup foldera zavisi od `__dirname` i strukture kompajliranog izlaza

**Prioritet: P2. Potrebna runtime provera.**

`BACKUP_DIR` se formira relativno od `__dirname`. Kada se promeni TypeScript output layout (što je već problem u DEP-01), menja se i broj direktorijuma do backup foldera.

**Popravka:** koristiti obavezni `BACKUP_DIR` iz ENV konfiguracije ili apsolutnu persistent volume putanju; validirati da direktorijum nije web-root ni unutar deploy paketa.

### SEC-14 — Javni endpoint za prijem frontend logova može se koristiti za spam/poisoning

**Prioritet: P2.**

`POST /api/logs` je javna funkcija i prihvata poruku/kontekst od browsera. Postoji size validation, što je dobro, ali izvorni sadržaj je nepouzdan. Pošto je rate limiter trenutno pogrešno montiran na ceo API, log limiter ne štiti izolovano samo tu rutu.

**Popravka:** mali limit isključivo na `/api/logs`, ograničiti tip/dužinu dubinu `errorDetails`, redigovati URL, neutralizovati newline/CRLF i ne koristiti korisnički tekst kao strukturisani log format bez sanitizacije.

### SEC-15 — Test suite sadrži destruktivno čišćenje baze

**Prioritet: P1 pre CI/test deployment-a. Potvrđeno u test kodu.**

`backend/src/tests/bookings.test.ts` pre i posle testova briše `ReservationRequest`, `Booking` i `Apartment` zapise. Test skripta koristi `.env.test`, ali u prikazanom kodu nema zaštitne provere da baza zaista ima test identitet/ime.

**Posledica:** pogrešno podešen `.env.test` može obrisati podatke pogrešne baze.

**Popravka:** test DB mora imati obavezan prepoznatljiv naziv/sufiks i posebnog DB user-a bez privilegija nad produkcijom. Pre cleanup-a proveriti hostname/dbname allowlist i prekinuti test ako nije test baza. Najbolje pokretati PostgreSQL container za svaki CI job.

### SEC-16 — U E2E fajlu postoji hardkodovana test lozinka i nepostojeći token helper endpoint

**Prioritet: P2. Potvrđeno u dostavljenom kodu.**

`e2e/bookingFlow.spec.ts` sadrži hardkodovanu admin lozinku i poziva `/api/tests/get-latest-token`, koji nije pronađen u dostavljenim rutama. Playwright konfiguracija ne podiže `webServer`, pa zahteva ručno pokrenute servise.

**Popravka:** lozinku prebaciti u CI secret/test env varijablu; ne dodavati produkcioni helper endpoint koji vraća verifikacioni token. Za test koristiti direktan DB fixture/seed ili namenski test mail sink. U CI eksplicitno podići servis ili dodati `webServer` konfiguraciju.

### SEC-17 — Prisma/JWT runtime validacija payload-a je delimična

**Prioritet: P2.**

JWT payload se kastuje u TypeScript interfejs posle `jwt.verify()`, ali compile-time cast nije runtime validacija strukture. Potpis štiti od neovlašćene izmene, ali ne garantuje da su svi claim-ovi prisutni u očekivanom obliku u slučaju greške u potpisivanju/legacy tokena.

**Popravka:** runtime schema validacija `userId`, `role`, `tokenVersion`, eksplicitno dozvoljeni algoritam, issuer/audience ako postoje, i kratko trajanje tokena uz server-side revokaciju.

---

## 8. Ostali testni i kvalitetni nedostaci

### TEST-01 — Frontend testovi su zastareli u odnosu na aktuelne shared module

**Prioritet: P1. Potvrđeno u snapshot-u.**

Pored missing import-a, postojeći testovi očekuju `parseDateStr` i `formatDate` u `frontend/src/utils/dates`, dok je aktuelna implementacija `parseYMDString` i `formatDisplayDate` u `shared/dates.ts`. Testovi za pricing očekuju alternativni `pricingCalculator`/fallback ponašanje, dok centralni `shared/pricing.ts` baca `PRICING_FAILED` kada nema odgovarajuće tarife.

**Popravka:** testirati javne shared funkcije i stvarne API klijente. Ne održavati test-only duplikat datumskog i pricing algoritma.

### TEST-02 — Testovi rezervacija šalju timestamp umesto `YYYY-MM-DD`

**Prioritet: P1. Potvrđeno u prikazanim testovima.**

Backend validatori zahtevaju `YYYY-MM-DD`, ali deo `bookings.test.ts` šalje ISO timestamp stringove. Očekivanja 201/409 mogu zbog toga pasti na 400 validaciji, pa testovi ne proveravaju ono što imena testova sugerišu.

**Popravka:** fixture vrednosti držati kao `YMDString`, a posebno napisati negativni test koji dokazuje da se ISO timestamp za date-only polje odbija.

### TEST-03 — „Stress and attack“ test nije stvarni stress/pentest test

**Prioritet: P2.**

`stress-and-attack.test.ts` radi unit testove helper-a i mock-uje funkcije, uključujući symbol koji se ne poklapa sa stvarnim API export-om (`createBooking` naspram `createBookingApi`). To ne proverava concurrency, auth bypass, rate limit, DB lock ili stvarni API response.

**Popravka:** dodati integracione testove nad test bazom i HTTP serverom, concurrency testove sa paralelnim rezervacijama, i odvojene security testove.

### TEST-04 — Backend build i test ne smeju koristiti isti DB lifecycle

**Prioritet: P1.**

`npm test` prvo radi `prisma db push` nad `.env.test`, pa pokreće Jest. To je korisno za lokalni test, ali mora biti izolovano od realne baze i u CI-u mora imati eksplicitnu zaštitu. Za produkciju koristiti migracije, ne `db push`.

---

## 9. Funkcionalnosti koje se preklapaju ili imaju više izvora istine

Ovo nisu sve bugovi same po sebi, ali povećavaju mogućnost regresije i otežavaju održavanje.

### 9.1 Dva različita modela odgovora rezervacija

- Backend vraća bare `ApiBooking[]`.
- Frontend očekuje `{ bookings, nextCursor }`.
- API tipovi i komentari navode dodatnu paginaciju koja ne postoji.

**Preporuka:** jedan DTO + jedan envelope + jedna validacija response-a (ili generated API schema). Cache mora čuvati isti DTO koji endpoint vraća.

### 9.2 Više načina normalizacije datuma

- `parseYMDString()` / `YMDString`;
- `Date` i `toISOString().slice(0,10)`;
- `String(value).slice(0,10)`;
- `new Date(ymd)` pa `date-fns/format`;
- `dateOnlyToPrismaDate()` / `prismaDateToDateOnly()`.

**Preporuka:** zadržati samo brendirani YMD + Zod ulaz + Prisma adapter. Svi ostali putevi za date-only treba da nestanu.

### 9.3 Pricing algoritam i obećanje „default price“

Aktuelni obračun treba da bude `shared/pricing.ts`, a backend `bookingConflict.ts` samo adapter ka tom algoritmu. U testovima i UI-u ne sme postojati drugi fallback algoritam ako nije identičan poslovni zahtev.

### 9.4 Dve semantike za otkazivanje

Otkazivanje kroz DELETE šalje email; status `CANCELLED` kroz PATCH ne radi isto. Iz perspektive domena to je jedna operacija, ne dve različite implementacije.

### 9.5 Keš invalidacija na više načina

Neki kontroleri ručno brišu globalni key, a neki koriste `invalidateApartmentCache`/`invalidateBookingCache`. Ovo već daje stale-detail bug.

**Preporuka:** jedan servis za mutacije/invalidaciju, sa eksplicitnim domen-scope ključevima. Za više instanci Redis/pub-sub ili verzionisanje keša.

### 9.6 Rate limiting slojevi se preklapaju i nisu pravilno pozicionirani

Postoje global limiter, log limiter, global identity limiter, login limiter i mutation limiter. Deo se izvršava pre auth-a, log limiter je globalan i login limit se ne poklapa sa komentarom.

**Preporuka:** definisati tabelu politika po grupi ruta:

| Ruta | Identitet limitiranja | Predlog |
|---|---|---|
| `/api/auth/login` | IP + account fingerprint | Stroži limit, postepeno usporavanje |
| Javni `POST /booking-requests` | IP + ograničenja po apartmanu | Anti-spam, captcha po potrebi |
| Javni `GET` | IP | Umeren globalni limit |
| Admin mutacije | user ID + IP | Niži burst limit, audit log |
| `/api/logs` | IP | Mali payload i mali nezavisni limit |

### 9.7 Health endpointi se preklapaju

Postoje `/api/test` i `/api/health`. Potreban je jedan jednostavan liveness i jedan readiness endpoint sa jasnom semantikom, bez detalja o greškama baze u javnom odgovoru.

---

## 10. Dobre postojeće odluke koje treba sačuvati

Audit nije samo lista nedostataka. Sledeći delovi su dobro postavljeni i ne treba ih menjati bez razloga:

- `YMDString` i validacija stvarnog kalendarskog datuma u shared sloju;
- UTC računanje broja noćenja, bez DST greške;
- intervali rezervacija `[startDate, endDate)`;
- PostgreSQL `DATE` za datume boravka i tarifne periode;
- Prisma transakcije i zaključavanje reda apartmana kod glavnog create booking toka;
- soft-delete status rezervacije (`CANCELLED`) koji čuva istoriju;
- Zod validacija i fail-fast provera obaveznih environment varijabli;
- `HttpOnly`, `Secure` u produkciji, `SameSite: Strict` i 2h JWT istek;
- bcrypt za lozinke;
- maskiranje podataka gosta za javni booking DTO;
- HTML escaping helper-i u email template-ima;
- fire-and-forget email ideja koja sprečava da SMTP round-trip blokira HTTP odgovor — ali treba je zameniti pouzdanim outbox/queue procesom.

---

## 11. Predloženi redosled popravki

### Faza A — zaustaviti release dok se ne uklone P0

1. Ispraviti backend TypeScript output i `npm start` putanju.
2. Popraviti frontend build: ukloniti missing import-e ili migrirati testove na shared module.
3. Uskladiti `GET /api/bookings` response DTO sa frontend hook-om.
4. Uskladiti `GET /api/apartments/:id/rates` response na cold/cache path-u.
5. Popraviti `conditionalCreateSchema` tako da approval traži samo `requestId` i dozvoljeni override.
6. Popraviti `updateApartmentRateSchema` — razdvojiti params/body validaciju.
7. Onemogućiti `CANCELLED -> CONFIRMED` bez provere konflikta i DB zaštite.

### Faza B — integritet baze i datuma

1. Uvesti PostgreSQL exclusion constraint za potvrđene rezervacije.
2. Uvesti exclusion constraint za sezonske tarife po apartmanu i kapacitetu.
3. Dodati `isDeleted=false` proveru u sve write/approval tokove.
4. Zadržati `DATE` za rezervacione i tarifne datume; sve timestamp kolone eksplicitno prebaciti na `TIMESTAMPTZ` migracijom.
5. Ukloniti `Date|string`, `.slice(0,10)` i `new Date(ymd)` iz frontend date-only putanje.
6. Popraviti `ApartmentRatesManager` da koristi shared `formatDisplayDate`.
7. Dodati timezone matrix testove i PostgreSQL DATE round-trip integracioni test.
8. Razjasniti poslovno pravilo default rate-a i uskladiti UI, shared pricing i backend.

### Faza C — bezbednost i privatnost

1. Premestiti log limiter samo na `/api/logs`.
2. Ispraviti rate-limit redosled i koristiti Redis/shared store kada postoji više replika.
3. Login limiter pooštriti i primeniti definisani `sensitiveAuthRateLimiter`.
4. Zameniti Host-header redirect sa kanonskim backend URL-om.
5. Ograničiti CORS na stvarne produkcione frontend origin-e, bez tretiranja CORS-a kao autentikacije.
6. Uvesti CSRF/Origin proveru za cookie-auth mutacije.
7. Atomizovati i promeniti email verifikaciju u eksplicitni POST korak.
8. Uvesti Pino redaction i ukloniti query string iz remote logovanja.
9. Redigovati `emailToken` i PII iz backup-a, šifrovati i ograničiti pristup.
10. Prebaciti pune backup-e u queue/single-flight worker i sprečiti backup nakon svake male mutacije.
11. Uvesti pouzdanu revokaciju sesija i graceful shutdown.

### Faza D — release proces i testovi

1. Produkcioni environment mora zahtevati javne HTTPS URL-ove i SMTP konfiguraciju ili eksplicitno deaktivirati guest verification tok.
2. Uvesti migracije i CI `prisma migrate deploy` nad staging-om.
3. Pokretati frontend/backend build, lint, unit, integration i E2E testove kao odvojene CI korake.
4. Test baza mora biti izolovana; dodati zaštitni DB name/host allowlist pre destructive cleanup-a.
5. E2E testove povezati na stvarne rute i test mail sink; ukloniti hardkodovane kredencijale.
6. Dodati observability: request ID, latencija, error rate, DB pool, backup queue, broj neuspelih emailova.

---

## 12. Red-team test plan — bezbedno izvršiti na staging-u

Sledeći scenariji su predlog za testiranje. Koristiti isključivo izolovanu staging/test bazu i test naloge.

### RT-01 — Pokušaj reaktivacije otkazane rezervacije

1. Kreirati rezervaciju A za apartman X i period `[2027-07-01, 2027-07-05)`.
2. Otkazati rezervaciju A.
3. Kreirati i potvrditi rezervaciju B za isti apartman i preklopljen period.
4. Admin poziva PATCH rezervacije A sa `{ "status": "CONFIRMED" }`.
5. **Očekivanje nakon popravke:** HTTP 409; nijedna transakcija ne sme proizvesti dva potvrđena preklapajuća reda.

### RT-02 — Soft-deleted apartman

1. Admin soft-delete apartman X.
2. Pokušati javni `POST /api/booking-requests` sa njegovim ID-jem.
3. Pokušati admin `POST /api/bookings` sa istim ID-jem.
4. **Očekivanje nakon popravke:** 404/409; ne nastaje novi request/booking.

### RT-03 — Rate limit logova ne sme blokirati kalendar

1. Poslati 31 zahtev u jednom minutu ka `/api/logs` sa iste test IP adrese.
2. Potom pozvati `/api/health`, `/api/apartments` i `GET /api/bookings`.
3. **Očekivanje nakon popravke:** limitira se samo log endpoint; poslovni GET zahtevi imaju svoj odvojen limit.

### RT-04 — Javni pristup otkazanim rezervacijama

1. Bez cookie-ja pozvati `GET /api/bookings?status=CANCELLED`.
2. **Očekivanje nakon popravke:** javni response ne sadrži nijedan CANCELLED red, nezavisno od query parametra.

### RT-05 — Host header redirect

U staging-u testirati HTTP zahtev sa Host vrednošću koja nije u allowlist-i i proveriti `Location` header.

**Očekivanje nakon popravke:** redirect uvek koristi kanonski host, ili zahtev sa nepoznatim hostom bude odbijen.

### RT-06 — Paralelna email verifikacija

1. Napraviti test guest request sa jednim važećim tokenom.
2. Istovremeno poslati više potvrda sa istim tokenom.
3. **Očekivanje nakon popravke:** tačno jedan zahtev uspe; token je jednokratan; admin notification/outbox event nastaje tačno jednom.

### RT-07 — Izmena tarifa pod konkurencijom

Paralelno poslati dva preklapajuća rate upisa za isti apartman i kapacitet.

**Očekivanje nakon popravke:** tačno jedan upis uspe, drugi dobije konflikt. DB constraint je poslednja linija odbrane čak i kada se zahtev izvršava iz drugog procesa.

### RT-08 — CORS nije autentikacija

Pozvati admin endpoint bez validne sesije, sa lažnim `Origin` header-om koji je u allowlist-i.

**Očekivanje:** i dalje 401/403 zbog auth/role, ne zbog CORS-a. CORS ne sme biti jedina kontrola pristupa.

### RT-09 — Cookie/CSRF

U browser staging-u pokušati mutaciju sa nepoverljivog origin-a/sibling subdomain-a.

**Očekivanje:** Origin/CSRF zaštita odbija zahtev; SameSite je dodatni sloj, ne jedina garancija.

### RT-10 — Backup load

Kreirati kontrolisanu seriju promena u test bazi i pratiti broj paralelnih backup procesa, memory, CPU, disk i DB query load.

**Očekivanje nakon popravke:** jedan kontrolisan background posao, bez punog export-a za svaku mutaciju.

---

## 13. Release acceptance checklist

Deployment ne treba odobriti dok sve stavke u ovoj listi nisu potvrđene:

- [ ] `backend npm run build` prolazi iz čistog checkout-a.
- [ ] `backend npm start` zaista podigne server iz emitovanog `dist` artefakta.
- [ ] `frontend npm run build` prolazi iz čistog checkout-a.
- [ ] Frontend produkcioni bundle ne poziva `localhost`.
- [ ] `GET /api/bookings` uvek vraća dokumentovan response envelope.
- [ ] Cold-cache i warm-cache odgovori za apartmane/rate/booking su identični po obliku.
- [ ] Approval request prolazi kroz FE -> validation -> controller -> transaction.
- [ ] PATCH sezonske cene prolazi validaciju i update.
- [ ] Nema mogućnosti dvostruke potvrđene rezervacije ni kroz status reaktivaciju ni kroz konkurentne zahteve.
- [ ] Soft-deleted apartman nije moguće rezervisati ni kroz javni request ni kroz admin API.
- [ ] PostgreSQL exclusion constraint-i su u migracijama i testirani.
- [ ] Date-only podaci se prenose samo kao `YYYY-MM-DD` i čuvaju u `DATE` kolonama.
- [ ] Timestamp instanti su `TIMESTAMPTZ` i API ih vraća kao UTC ISO string sa `Z`.
- [ ] Testovi prolaze u UTC, Europe/Belgrade, America/Los_Angeles i Pacific/Kiritimati.
- [ ] `ApartmentRatesManager` prikazuje isti YMD datum u svim vremenskim zonama.
- [ ] SMTP je obavezan u produkciji ili guest verification funkcionalnost eksplicitno nije aktivirana.
- [ ] HTTPS redirect ne koristi neprovereni Host header.
- [ ] CORS produkcioni origin-i ne uključuju localhost.
- [ ] Cookie mutacije imaju CSRF/Origin zaštitu.
- [ ] Login i API limiteri su pravilno odvojeni i deljeni među replikama ako je potrebno.
- [ ] Logovi ne čuvaju PII, tokene ni URL query string.
- [ ] Backup je šifrovan, ograničeno dostupan i ne uključuje `emailToken`.
- [ ] Backup posao je kontrolisan i ne pokreće se puni export posle svake mutacije.
- [ ] Testovi ne mogu pristupiti produkcionoj bazi i ne sadrže hardkodovane tajne.
- [ ] Graceful shutdown, readiness i liveness ponašanje su provereni u staging-u.
- [ ] Postoji restore test backup-a, ne samo uspešan backup job.

---

## 14. Konačna odluka

**Trenutna preporuka: NE DEPLOY-OVATI u produkciju.**

Najpre rešiti P0 stavke: backend start putanju, frontend build nedostajuće module, response contract za rezervacije, response contract za rate, approval validaciju, update-rate validaciju i mogućnost reaktivacije otkazane rezervacije bez konfliktnog testa. Odmah potom zatvoriti P1 bezbednosne i integritetske probleme: soft-deleted apartmani, rate limiter na celom API-ju, host-header redirect, verifikacioni race, backup koji se pokreće na svaku mutaciju i DB constraint-i.

Najvažnija preporuka za datume: **ne uvoditi novi globalni format niti pretvarati sve datume u UTC timestamp.** Zadržati `YMDString` / JSON `YYYY-MM-DD` / PostgreSQL `DATE` za datume boravka i cene; koristiti `TIMESTAMPTZ` i UTC ISO string samo za stvarne trenutke. Konverziju `YMDString <-> Prisma Date` držati u jednom adapteru na granici baze. Time se uklanja većina nepotrebnih cast-ova i čuva isti kalendarski datum u svim vremenskim zonama.

Ovaj izveštaj obuhvata probleme vidljive u dostavljenom snapshot-u. Konačni release potpis treba dati tek nakon stvarnog clean build-a, integracionih testova sa PostgreSQL-om, timezone matrice i kontrolisanih red-team testova na staging-u.
