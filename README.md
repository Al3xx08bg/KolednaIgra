# 🎄 Коледна Игра

Коледно уеб приложение с мини игри, приятели, чат, групи, магазин и multiplayer в реално време.
ASP.NET Core (.NET 10) + чист HTML/CSS/JS. Не са нужни външни пакети.

## Стартиране
- **Visual Studio:** отвори `KolednaIgra.slnx` и натисни **F5** (профил `http` или `https`).
- **Терминал:** `dotnet run` и отвори http://localhost:5104

За да тестваш multiplayer на един компютър, отвори втори браузър (или инкогнито прозорец) и влез с друг профил.

## Какво има
- Регистрация / вход (паролите са хеширани с PBKDF2), уникален 8-цифрен номер за всеки играч
- 6 мини игри: Хвани подаръка, Снежна битка, Коледна памет, Полет с шейната, Бягащият елен, Коледен морски шах
- Игра с приятел в реално време (покани, живи точки на противника, реванш) — **+15% монети**
- Странично меню: Профил (статистика, редакция, смяна на парола, изтриване), Приятели, Чат, Групи, Настройки
- Групи: създателят/админите добавят приятели, премахват, повишават админи, преименуват, предават собственост, изтриват
- Настройки: музика, звуци (с плъзгачи), език (БГ / RU / EN — пълен превод), сняг, известия
- Монети (от игрите) и джемове (премиум) горе вдясно; магазин долу вляво с аватари, рамки, цветове на името, титли и фонове
- Дневен подарък (7-дневна серия), класация (световна и приятели), нива и трофеи

## Данни
Всичко се пази в `App_Data/koledna-data.json` (създава се автоматично). Изтрий файла, за да започнеш на чисто.

## Реални плащания (джемове) — Stripe
Джемовете се купуват със **Stripe Checkout** (карта, Apple Pay, Google Pay). Цената винаги идва от сървъра
(`Game/Catalog.cs` → `GemPacks`), а джемовете се добавят **само** след като Stripe потвърди плащането:
- `POST /api/gems/checkout` — създава сесия за плащане и пренасочва играча към страницата на Stripe
- `POST /api/stripe/webhook` — Stripe известява сървъра (подписът се проверява) → джемовете се добавят
- `POST /api/gems/verify` — резервна проверка, когато играчът се върне (питаме Stripe директно)

Всяко плащане се кредитира най-много веднъж. Сумата, пакетът и играчът се сверяват със записа на сървъра.

### Настройка
1. Направи акаунт в https://dashboard.stripe.com и вземи **тестов** Secret key (`sk_test_...`) от *Developers → API keys*.
2. **Не слагай ключовете в `appsettings.json`.** Във Visual Studio: десен бутон на проекта → **Manage User Secrets** и въведи:
   ```json
   {
     "Payments": {
       "Stripe": {
         "SecretKey": "sk_test_...",
         "WebhookSecret": "whsec_..."
       }
     }
   }
   ```
3. Webhook при локална разработка: инсталирай [Stripe CLI](https://docs.stripe.com/stripe-cli) и пусни
   `stripe listen --forward-to localhost:5104/api/stripe/webhook`. Той показва `whsec_...` — сложи го като `WebhookSecret`.
   (Без webhook плащането пак се кредитира чрез проверката при връщане.)
4. Тествай с карта `4242 4242 4242 4242`, произволна бъдеща дата и произволен CVC.
5. **Production:** в Stripe Dashboard → *Developers → Webhooks* добави `https://ТВОЯ-ДОМЕЙН/api/stripe/webhook`
   със събитията `checkout.session.completed` и `checkout.session.async_payment_succeeded`.
   Сложи live ключовете като environment variables на сървъра: `Payments__Stripe__SecretKey`, `Payments__Stripe__WebhookSecret`.

Валутата се сменя с `Payments:Stripe:Currency` (по подразбиране `eur`). `"Mode": "demo"` в `appsettings.json` връща
симулираните безплатни покупки за тестване без Stripe.

## Структура
- `Game/` — C# backend: модели, JSON база, каталог на магазина и награди, REST API, WebSocket hub
- `Pages/Index.cshtml` — HTML на приложението
- `wwwroot/css/game.css` — стил
- `wwwroot/js/` — `i18n.js` (преводи), `audio.js` (синтезирана музика/звуци), `games.js` (игрите), `app.js` (логика)

## Качване онлайн (Azure App Service)
> **Препоръчано:** автоматично публикуване от GitHub при всяко качване в `main` — виж [DEPLOY.md](DEPLOY.md).
> Долните стъпки са ръчният вариант от Visual Studio.

1. Visual Studio → десен бутон на проекта → **Publish** → **Azure** → **Azure App Service (Windows)** → **Create new** (регион West Europe) → **Publish**.
2. Azure Portal → App Service → **Configuration**:
   - General settings → **Web sockets: On**
   - Application settings: `Payments__Stripe__SecretKey`, `Payments__Stripe__WebhookSecret`
3. Stripe → Developers → Webhooks → `https://<име>.azurewebsites.net/api/stripe/webhook` (`checkout.session.completed`, `checkout.session.async_payment_succeeded`).
4. Само **една** инстанция (без scale-out) — базата е един файл.

Данните на Azure се пазят в `%HOME%\data\koledna` (извън сайта, публикуването не ги пипа). Друга папка: настройка `Storage__DataDir`.
Локалната `App_Data` не се качва.
