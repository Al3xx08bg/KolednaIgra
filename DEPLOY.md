# 🌐 Как да пуснеш играта онлайн (линк + автоматично обновяване)

След тази настройка играта ще е на адрес като **https://koledna-igra.azurewebsites.net**,
а всяка промяна, която качиш в `main` в GitHub, ще се публикува **автоматично** за 2–4 минути.

Как работи: файлът `.github/workflows/deploy-azure.yml` кара GitHub Actions да компилира проекта
при всяко качване в `main` и да го качи в Azure App Service. Ти само редактираш файловете и ги качваш.

---

## Какво дава безплатният план (Free F1)

| | Free F1 |
|---|---|
| Цена | 0 € |
| Процесорно време | 60 минути на ден (нулира се в полунощ UTC = 02:00 българско време, 03:00 през лятото) |
| Памет / диск | 1 GB / 1 GB |
| **WebSocket връзки** | **най-много 5 едновременно** |
| Always On | няма — сайтът „заспива“ след ~20 мин без посетители, първото отваряне после е бавно (10–30 сек) |
| Адрес | само `*.azurewebsites.net` (без собствен домейн) |

⚠️ Важно за тази игра: чатът, приятелите онлайн и multiplayer-ът ползват WebSocket, затова
на безплатния план **реално могат да са онлайн около 5 играчи наведнъж**. За тестване и показване
на приятели е достатъчно. Ако стане тясно, смени плана на **Basic B1** (за Linux около 13 $/месец, хиляди връзки,
без заспиване) от *App Service → Scale up* — нищо друго не се променя.
Ако си ученик/студент, [Azure for Students](https://azure.microsoft.com/free/students) дава кредит без карта.

Ако за 60-те минути на ден процесорът се изчерпа, сайтът връща грешка 403 до следващото нулиране.

---

## Стъпка 1 — Azure акаунт
1. Отвори https://azure.microsoft.com/free и влез с Microsoft акаунт (или *Azure for Students*).
2. Може да поиска карта за проверка — на Free F1 плана **не се таксува нищо**.

## Стъпка 2 — Създай уеб приложението (App Service)
1. Отвори https://portal.azure.com → **Create a resource** → **Web App** → **Create**.
2. Раздел **Basics**:
   - **Resource Group:** *Create new* → `koledna`
   - **Name:** например `koledna-igra` (това става адресът `koledna-igra.azurewebsites.net`; ако е зает, избери друго)
   - **Publish:** `Code`
   - **Runtime stack:** `.NET 10 (LTS)`
   - **Operating System:** `Linux` (по-евтин е, ако някога минеш на платен план)
   - **Region:** `West Europe` (или `North Europe`)
   - **Pricing plan:** *Create new* → избери **Free F1**
3. Раздел **Deployment**: ако има **Basic authentication** → избери **Enable**. (Не пускай *Continuous deployment* оттук — ние вече имаме workflow.)
4. **Review + create** → **Create**. Изчакай 1–2 минути → **Go to resource**.

## Стъпка 3 — Настройки на приложението
В страницата на приложението:
1. **Settings → Configuration → General settings**:
   - **Web sockets:** `On` ← задължително, иначе чатът и multiplayer-ът не работят
   - **SCM Basic Auth Publishing Credentials:** `On` ← нужно за ключа от стъпка 4
   - **Save** → **Continue**
2. (По желание) Плащания: ако още нямаш Stripe ключове, в **Environment variables → App settings** добави
   `Payments__Mode` = `demo` → купуването на джемове ще е безплатно/симулирано.
   С истински Stripe добави `Payments__Stripe__SecretKey` и `Payments__Stripe__WebhookSecret` (виж README).
   Натисни **Apply** / **Save**.

> В някои версии на портала тези настройки са под **Settings → Environment variables** и
> **Settings → Configuration (preview)** — имената на опциите са същите.

## Стъпка 4 — Изтегли ключа за публикуване
1. **Overview** → горе **Download publish profile** (ако бутонът е сив, върни се на стъпка 3 и пусни *SCM Basic Auth*, после презареди страницата).
2. Сваля се файл `koledna-igra.PublishSettings`. Отвори го с Notepad и **копирай цялото съдържание**.
   ⚠️ Това е парола — не го качвай в репото и не го пращай на никого.

## Стъпка 5 — Дай ключа на GitHub
Отвори https://github.com/Al3xx08bg/KolednaIgra → **Settings** → **Secrets and variables** → **Actions**:
1. Таб **Secrets** → **New repository secret**
   - Name: `AZURE_WEBAPP_PUBLISH_PROFILE`
   - Secret: постави съдържанието от стъпка 4 → **Add secret**
2. Таб **Variables** → **New repository variable**
   - Name: `AZURE_WEBAPP_NAME`
   - Value: името от стъпка 2 (напр. `koledna-igra`) → **Add variable**

## Стъпка 6 — Първо публикуване
1. В GitHub → **Actions** → **Build and deploy to Azure** → **Run workflow** → **Run workflow**.
2. След 2–4 минути и двете стъпки (build, deploy) стават зелени ✅.
3. Отвори **https://ИМЕТО.azurewebsites.net** — това е линкът, който пращаш на приятели.

---

## Как редактирам след това?
Всяко качване в `main` се публикува само. Избери както ти е удобно:

- **Visual Studio** (както досега): промени → *Git Changes* → **Commit All and Push**.
- **VS Code** (по-лек): отвори папката, промени → *Source Control* → **Commit** → **Sync**.
  За локален преглед с автоматично презареждане: в терминала `dotnet watch` (отваря http://localhost:5104).
- **Директно в браузъра:** в GitHub натисни клавиша **`.`** (точка) → отваря се онлайн редактор (github.dev) → промени → *Source Control* → **Commit & Push**.

Напредъкът се вижда в таб **Actions**. Ако нещо е червено ❌, отвори го — пише къде е грешката, а старата версия на сайта продължава да работи.

## Данни на играчите
Базата (`koledna-data.json`) на Azure се пази в `/home/data/koledna` — **публикуването не я трие**.
Локалната `App_Data` не се качва. Остави приложението на **една инстанция** (без scale-out).

## Stripe webhook (само ако ползваш истински плащания)
Stripe → *Developers → Webhooks* → `https://ИМЕТО.azurewebsites.net/api/stripe/webhook`
със събития `checkout.session.completed` и `checkout.session.async_payment_succeeded`.
