# CleanWeb DNS (Android)

Блокировщик рекламы и трекеров для **всех браузеров и приложений** на Android.
Работает как локальный VPN, через который идут только DNS-запросы: рекламные домены
получают NXDOMAIN, остальные запросы пересылаются на 1.1.1.1 (запасной — 8.8.8.8).
Трафик сайтов в VPN не заходит и никуда не отправляется.

- Встроенный список: домены из правил расширения (`rules_*.json`), ~290 шт.
- Кнопка «Обновить списки рекламы» скачивает hosts-список StevenBlack (~80 000 доменов).

## Ограничения
- Реклама YouTube и реклама с того же домена, что и сайт, на уровне DNS не блокируется (это делает расширение для Edge).
- Chrome с включённым «Безопасным DNS» (DoH) обходит фильтр — выключите его в настройках Chrome → Конфиденциальность.
- Одновременно может работать только один VPN.

## Сборка (Windows)
Gradle и AGP ломаются на кириллице в пути, поэтому собираем через латинский ярлык-junction:

```powershell
New-Item -ItemType Junction -Path C:\cwmax -Target "$env:USERPROFILE\Desktop\CleanWeb_MAX_Edge\android"
$env:JAVA_HOME="$env:USERPROFILE\.jdks\openjdk-25.0.2"; $env:TMP='C:\gtmp'; $env:TEMP='C:\gtmp'
cd C:\cwmax; .\gradlew.bat assembleDebug
```

APK: `app/build/outputs/apk/debug/app-debug.apk` (подписан debug-ключом, ставится на любой телефон
при разрешённой установке из неизвестных источников). Установка в эмулятор:
`adb install -r app\build\outputs\apk\debug\app-debug.apk`.
