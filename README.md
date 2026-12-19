# ProStage Timer

Сценический таймер с чистым видеовыходом — VIDEO LAND.

- **Скачать:** https://slavahoh1976-ops.github.io/prostage-timer/download/
- **Онлайн:** https://slavahoh1976-ops.github.io/prostage-timer/

Windows 10/11 — установщик и версия без установки. Mac — macOS 10.14 Mojave и новее (Intel и Apple Silicon).

## Устройство
- `index.html` — вся программа одним файлом (стили и шрифты встроены, работает без интернета).
- `desktop/electron` — оболочка для Windows и Mac: вывод на выбранный дисплей, автообновление.
- `VERSION` — версия; должна совпадать с `PS_VERSION` в `index.html`. Пуш в `main` → GitHub Actions собирает выпуск `v<версия>`.
- `download/` — страница загрузки.
