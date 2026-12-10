# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: bookingFlow.spec.ts >> Kritičan tok rezervacije: Od zahteva gosta do admin odobrenja >> Uspešan kompletan dvofazni ciklus rezervacije
- Location: e2e\bookingFlow.spec.ts:52:3

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: locator('.booking').filter({ hasText: 'Petar E2E Petrović' })
Expected: visible
Timeout: 10000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('.booking').filter({ hasText: 'Petar E2E Petrović' }) with timeout 10000ms
  - waiting for locator('.booking').filter({ hasText: 'Petar E2E Petrović' })

```

```yaml
- button "← Mesec"
- button "← Nedelja"
- text: januar 2027.
- button "Nedelja →"
- button "Mesec →"
- button "Danas"
- text: Rezervacije 0 Popunjenost 0% Prevuci za pomeranje · Desni klik za brisanje 🔑 Admin
- button "💰 Cenovnik i sezone"
- button "Zahtevi na čekanju 📬"
- button "Odjavi se 🚪"
- text: Apartman || Kapacitet Apartment 1 2 - 2 👤 Apartment 10 Apartment 2 Apartment 3 Apartment 4 Apartment 5 Apartment 6 Apartment 7 Apartment 8 Apartment 9 10 ned 11 pon 12 uto 13 sre 14 čet 15 pet 16 sub 17 ned 18 pon 19 uto 20 sre 21 čet 22 pet 23 sub 24 ned 25 pon 26 uto 27 sre 28 čet 29 pet 30 sub 31 ned 1 pon 2 uto 3 sre 4 čet 5 pet 6 sub 7 ned 8 pon
```

# Test source

```ts
  32  |   await prisma.apartmentRate.deleteMany({ where: { apartmentId: firstApt.id } });
  33  |   const today = todayYMD();
  34  |   await prisma.apartmentRate.create({
  35  |     data: {
  36  |       apartmentId: firstApt.id,
  37  |       startDate: dateOnlyToPrismaDate(addDaysYMD(today, -1)),
  38  |       endDate: dateOnlyToPrismaDate(addDaysYMD(today, 365)),
  39  |       price: 100,
  40  |       capacity: 2,
  41  |     },
  42  |   });
  43  | });
  44  | 
  45  | test.afterAll(async () => {
  46  |   await prisma.reservationRequest.deleteMany({ where: { email: TEST_GUEST.email } });
  47  |   await prisma.booking.deleteMany({ where: { email: TEST_GUEST.email } });
  48  |   await prisma.$disconnect();
  49  | });
  50  | 
  51  | test.describe('Kritičan tok rezervacije: Od zahteva gosta do admin odobrenja', () => {
  52  |   test('Uspešan kompletan dvofazni ciklus rezervacije', async ({ browser }) => {
  53  |     const guestContext = await browser.newContext({ locale: 'sr-RS' });
  54  |     const guestPage = await guestContext.newPage();
  55  | 
  56  |     // ── FAZA 1: GOST ŠALJE ZAHTEV SA JAVNOG KALENDARA ────────────────────────
  57  |     await guestPage.goto('/calendar');
  58  | 
  59  |     const firstRowFreeCells = guestPage.locator('.row').first().locator('.cell.free');
  60  |     await expect(firstRowFreeCells.first()).toBeVisible({ timeout: 10_000 });
  61  | 
  62  |     await firstRowFreeCells.nth(2).dispatchEvent('mousedown');
  63  |     await firstRowFreeCells.nth(2).dispatchEvent('mouseup');
  64  | 
  65  |     const modal = guestPage.locator('.modal');
  66  |     await expect(modal).toBeVisible();
  67  |     await expect(modal.locator('.modal-title')).toHaveText('Zahtev za rezervaciju');
  68  | 
  69  |     await modal.getByPlaceholder('Vaše ime').fill(TEST_GUEST.name);
  70  |     await modal.getByPlaceholder('Email adresa').fill(TEST_GUEST.email);
  71  |     await modal.getByPlaceholder('Broj telefona (opcionalno)').fill(TEST_GUEST.phone);
  72  | 
  73  |     await modal.getByRole('button', { name: 'Pošalji zahtev' }).click();
  74  |     await expect(modal.locator('.modal-notice--error')).toBeHidden({ timeout: 5_000 });
  75  |     await expect(modal).toBeHidden({ timeout: 10_000 });
  76  | 
  77  |     // ── FAZA 2: EMAIL VERIFIKACIJA ───────────────────────────────────────────
  78  |     const createdRequest = await prisma.reservationRequest.findFirst({
  79  |       where: { email: TEST_GUEST.email, status: 'PENDING_EMAIL' },
  80  |       orderBy: { createdAt: 'desc' },
  81  |     });
  82  | 
  83  |     expect(createdRequest).not.toBeNull();
  84  |     expect(createdRequest?.emailToken).toBeTruthy();
  85  | 
  86  |     const verifyPage = await guestContext.newPage();
  87  |     await verifyPage.goto(`${BACKEND_URL}/api/bookings/verify?token=${createdRequest!.emailToken}`);
  88  |     await expect(verifyPage.locator('h1')).toContainText('Email uspešno verifikovan');
  89  | 
  90  |     // ── FAZA 3: ADMIN PRIJAVA I ODOBRAVANJE ZAHTEVA ──────────────────────────
  91  |     const adminContext = await browser.newContext({ locale: 'sr-RS' });
  92  |     const adminPage = await adminContext.newPage();
  93  | 
  94  |     await adminPage.goto('/login');
  95  |     await adminPage.locator('input[type="email"]').fill(ADMIN_EMAIL);
  96  |     await adminPage.locator('input[type="password"]').fill(ADMIN_PASSWORD);
  97  |     await adminPage.locator('button[type="submit"]').click();
  98  | 
  99  |     await expect(adminPage).toHaveURL('/calendar');
  100 |     await adminPage.getByRole('button', { name: /Zahtevi na čekanju/i }).click();
  101 |     await expect(adminPage).toHaveURL('/admin/requests');
  102 | 
  103 |     const guestRow = adminPage.locator('tr', { hasText: TEST_GUEST.name });
  104 |     await expect(guestRow).toBeVisible();
  105 | 
  106 |     let lastDialogMessage = '';
  107 |     adminPage.on('dialog', async (dialog) => {
  108 |       lastDialogMessage = dialog.message();
  109 |       await dialog.accept();
  110 |     });
  111 | 
  112 |     await guestRow.getByRole('button', { name: /Odobri/i }).click();
  113 |     await expect.poll(() => lastDialogMessage, { timeout: 10_000 }).toContain('uspešno odobren');
  114 |     await expect(guestRow).toBeHidden({ timeout: 10_000 });
  115 | 
  116 |     // ── FAZA 4: VERIFIKACIJA POTVRĐENE REZERVACIJE NA KALENDARU ──────────────
  117 |     // 1. Tek nakon uspešnog odobravanja proveravamo da je rezervacija u bazi
  118 |     const confirmedBooking = await prisma.booking.findFirst({
  119 |       where: { email: TEST_GUEST.email, status: 'CONFIRMED' },
  120 |     });
  121 |     expect(confirmedBooking).not.toBeNull();
  122 | 
  123 |     // 2. Vraćamo se na kalendar i pomeramo za 1 mesec unapred
  124 |     await adminPage.getByRole('link', { name: /Nazad na Kalendar/i }).click();
  125 |     await expect(adminPage).toHaveURL('/calendar');
  126 | 
  127 |     await expect(adminPage.locator('.row').first()).toBeVisible({ timeout: 10_000 });
  128 |     await adminPage.getByRole('button', { name: 'Mesec →' }).click();
  129 | 
  130 |     // 3. Provera da je traka rezervacije vidljiva na kalendaru
  131 |     const bookingBar = adminPage.locator('.booking', { hasText: TEST_GUEST.name });
> 132 |     await expect(bookingBar).toBeVisible({ timeout: 10_000 });
      |                              ^ Error: expect(locator).toBeVisible() failed
  133 | 
  134 |     await guestContext.close();
  135 |     await adminContext.close();
  136 |   });
  137 | });
  138 | 
```