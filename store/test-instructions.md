# Заметки для проверяющих (вкладка «Test instructions»)

По документации магазина (cws-dashboard-test-instructions) эта вкладка необязательна и нужна, когда без особых условий не проверить всё. У Waysplit такое условие есть — компаньон и свои серверы, поэтому заполнить стоит. Текст — по-английски, вставить целиком.

```text
Waysplit is a VPN client for the user's OWN servers. It does not provide any servers or accounts, so there are no test credentials from us.

What the extension needs to work:
1. 64-bit Windows 10 or 11 and the Waysplit companion app. The extension itself cannot speak the VLESS and Hysteria2 protocols. The companion is a small Windows program connected via native messaging. It runs the open-source sing-box and Xray cores.
2. A server link (vless:// or hysteria2://) or a subscription URL from the user's VPN provider.

Without the companion, the "Getting started" page opens after installation. Step 1 says the companion is not installed and shows how to install it: three steps and a "Скачать" (Download) button for the companion archive from GitHub Releases.

The popup, opened by the toolbar icon, shows "Компаньон не установлен" (Companion is not installed) right away, with the same steps and the "Скачать" button; the same appears if you try to add a server link. Nothing breaks, and the extension makes no network requests.

To test with the companion, follow the steps below. The interface is in English or Russian, depending on Chrome's language. Below, the Russian names have the English ones in parentheses.
1. Download https://github.com/jacks553/waysplit/releases/latest/download/Waysplit-companion.zip from the latest release. Its SHA-256 is on https://github.com/jacks553/waysplit/releases/latest.
2. Extract it and run "Install.cmd". No admin rights are needed. It needs no internet: the official sing-box and Xray cores are included in the archive. It checks the files against SHA256SUMS.txt from the archive, copies the companion and the cores to %LOCALAPPDATA%\Programs\Waysplit and registers the companion for this extension only. Windows may show a SmartScreen warning because the program is not code-signed: click "Подробнее" (More info), then "Выполнить в любом случае" (Run anyway).
3. On the "Getting started" page click "Проверить ещё раз" (Check again), paste a vless:// or hysteria2:// link and click "Включить VPN" (Turn on VPN).
4. Everything else is in the popup, on the tabs at the bottom: "Главная" (Home), "Серверы" (Servers), "Правила" (Rules), "Настройки" (Settings). Home shows the round power key under the screen, the "Автовыбор сервера" (Auto-pick server) switch to the right of it, the current server and the "Этот сайт" (This site) block. That block has the "Через VPN" (Through VPN) and "Без VPN" (Without VPN) buttons and a server choice for the open site. The expand button in the popup header opens the same interface in a full tab. The popup has two designs: the new default one, styled as a push-button phone, and the classic one. To switch, click the Waysplit name in the popup header. It opens a menu with "Вид окна" (Design) and "Тема" (Theme). The same choice is in "Настройки" (Settings), section "Оформление" (Appearance).
5. New in 1.4.0. Auto mode picks a fast server and switches to another one if the server goes down, gets slow or keeps dropping connections. It is turned on with the "Автовыбор сервера" (Auto-pick server) switch on Home or with the first row "Авто" (Auto) in the server choice. Picking a server by hand turns Auto off. On a new installation Auto is on from the start. Background server checks use 1–2 MB of traffic per hour. A subscription has "Скопировать адрес" (Copy URL) on its screen and in its "⋯" menu on the "Серверы" (Servers) tab. It copies the subscription URL, so the user can add the subscription to a phone app. If the companion is older than 1.4.0, Home shows "Обновите компаньон" (Update the companion) with a "Скачать" (Download) button. Permissions are unchanged.
6. Site domains: after you add a "через VPN" (through VPN) rule for a site, the popup shows a framed notice. It explains and asks for an optional permission: webRequest and site access. Chrome asks once. If you allow it, the domains that this site's tab loads its video, images and scripts from are attached to the site's rule. They are listed in the rule's "⋯" menu, item "Домены сайта" (Site domains), and any domain can be removed. The option is "Автоматически добавлять домены сайта" (Add site domains automatically) in "Настройки" (Settings). In Auto mode the same permission lets Waysplit check the server right away when a site fails to load with a connection error. Requests are only observed, never blocked or modified, and nothing is sent anywhere. If you choose "Не сейчас" (Not now), everything else works as before.
7. To remove it, run "Uninstall.cmd". It asks whether to delete the device identifier as well. Press Enter to keep it, or type "yes" to delete it.

Source code: https://github.com/jacks553/waysplit, Apache 2.0 license.
Privacy policy: https://jacks553.github.io/waysplit/privacy.html
The screenshots show the interface with fictional sample data.
```

## Короткий вариант для поля до 500 знаков, версия 1.4.0

Если поле в панели принимает не больше 500 знаков, вставьте этот текст. В нём 489 знаков:

```text
Client for the user's OWN VLESS/Hysteria2 servers; no test accounts. Without our Windows companion it only shows install steps. To test: get https://github.com/jacks553/waysplit/releases/latest/download/Waysplit-companion.zip, extract, run Install.cmd. SmartScreen: More info, then Run anyway. Paste a vless:// or hysteria2:// link. New in 1.4.0: Auto mode with the "Auto-pick server" switch on Home, "Copy URL" for subscriptions, an "Update the companion" line. Permissions are unchanged.
```

Перевод: клиент для СОБСТВЕННЫХ серверов пользователя VLESS/Hysteria2, тестовых учётных записей нет. Без нашего компаньона для Windows показывает только шаги установки. Как проверить: скачать архив по ссылке, распаковать, запустить Install.cmd. Если появится SmartScreen, нажать More info, затем Run anyway. Вставить ссылку vless:// или hysteria2://. Новое в 1.4.0: режим "Авто" с переключателем "Auto-pick server" на главной, "Copy URL" у подписок, строка "Update the companion". Разрешения не менялись.

## Перевод полного текста

Перевод вкратце: серверов и учётных записей Waysplit не даёт. Без компаньона расширение сразу показывает понятную инструкцию по установке на странице "Начало работы" и в окне. Ничего не ломается, в сеть расширение не ходит. С компаньоном нужно скачать архив, запустить "Install.cmd", вставить ссылку и включить VPN. Новое в 1.4.0: режим "Авто" с переключателем "Автовыбор сервера", "Скопировать адрес" у подписки и строка "Обновите компаньон". Разрешения не менялись. Удаляет всё "Uninstall.cmd", он спросит про идентификатор устройства.

Тестовый сервер проверяющим не даём (решение автора, 8 ноября 2026 г.).
