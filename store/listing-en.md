# Waysplit in the Chrome Web Store: English listing

Тексты для английского языка карточки магазина (версия 1.2.0). Русские тексты лежат в `listing-ru.md`. Как добавить язык в панели и что проверить, написано в `STORE-CHECKLIST.md`, раздел про обновление до 1.2.0.

## Название

Waysplit. Берётся из manifest.json, на обоих языках одно.

## Краткое описание

Берётся из `extension/_locales/en/messages.json`, в панели не меняется. Предел 132 знака, сейчас 128:

> VPN for Chrome via your own VLESS, XHTTP and Hysteria2 servers: some sites through VPN, some without. Needs a Windows companion.

## Подробное описание

Текст автора от 2026-11-16. Вставить в поле Description для языка English целиком:

```text
Waysplit is a VPN for the Chrome browser only, through your own servers. The sites you choose go through VPN, the rest go without it. Other programs on your computer are not affected.

What it does
• VLESS servers with Reality, Vision and XHTTP, and Hysteria2 servers. They are added by vless:// and hysteria2:// links or by a subscription from your provider.
• Site rules: "always through VPN" and "always without VPN". Through VPN, a site goes through the current server or one you choose. A rule covers all subdomains, and you can set a whole domain zone.
• Site domains: the domains a site loads its video, images and scripts from follow the site's rule. For example, on a video site both the page and the video itself go through VPN. The list is shown next to the rule, and you can remove any domain.
• "Russian sites without VPN": a checkbox on the Home tab. When it is checked, sites in the .ru, .рф and .su zones and Russian services on other domains open without VPN even when the VPN is on. Your own rules take priority.
• Rules can work when the VPN is off: only the sites you chose go through VPN.
• Everything is controlled from the extension popup, on the Home, Servers, Rules and Settings tabs. For the open site there are "Through VPN" and "Without VPN" buttons and a server picker right on the Home tab.
• Two designs: the new one, styled as a push-button phone, and the classic one. The design and the theme are chosen in the menu that opens when you click the Waysplit name in the popup header.
• Auto mode: Waysplit picks a fast server from your favorites, or from all servers if you have no favorites. If the server goes down, gets slow or keeps dropping connections, Waysplit switches to the best of the others. You can turn the mode on with the "Auto-pick server" switch next to the big power key on the Home tab, or with the "Auto" row in the server picker. Background server checks use 1–2 MB of traffic per hour.
• You can also pick a server by hand, in one click. There are favorites and a ping check. Picking a server by hand turns Auto off.
• Leak protection: while the VPN is on, WebRTC does not reveal your real IP address. If the server is unavailable, the site will not open without VPN. You can change this in the settings.
• Subscriptions update automatically. Traffic, expiry date and provider messages are shown. You can copy a subscription URL: "Copy URL" is on the subscription screen and in its "⋯" menu on the Servers tab. This makes it easy to add the subscription to an app on your phone.
• Diagnostics and a debug report. The report hides keys, passwords, server addresses and ports, subscription addresses, site domains and the Windows user name.
• Interface in English and Russian.

What you need
• 64-bit Windows 10 or 11 and Chrome 120 or later.
• The Waysplit companion app for Windows. The extension does not connect to servers by itself: the companion does, using the open-source sing-box and Xray cores. To install it, download the archive, extract it and run Install.cmd. No administrator rights are needed, and the cores are already in the archive. The link and the steps are on the Getting started page, which opens after you install the extension.
• Your own servers: links or a subscription URL from your VPN provider. Waysplit does not provide servers.

Privacy
Servers, subscriptions, rules and settings are stored only on your computer. Waysplit has no server of its own, no accounts, analytics or ads, and the developer receives none of your data. The permission to see which domains tabs contact is optional: Waysplit asks for it once, and you can decline. It is needed for site domains: to add them automatically and to show the list of a tab's domains. In Auto mode it also lets Waysplit check the server right away when a site fails to load with a connection error. Details are in the privacy policy.

Open source, Apache 2.0 license. Questions and bug reports: https://github.com/jacks553/waysplit
```

## Снимки

Пять кадров 1280×800 лежат в `store/screenshots-en`: `1-popup.png`, `2-servers.png`, `3-rules.png`, `4-subscription.png`, `5-designs.png`. С версии 1.3.0 на кадрах 1–4 новое окно, кадр 5 показывает два вида окна рядом. С версии 1.4.0 на кадре 1 включён Авто, а кадр 2 показывает выбор сервера с первой строкой "Auto". Их делает команда `node tools/store-shots.js --lang=en`: то же окно и те же кадры, что в русских снимках, но окно, подписи и вымышленные данные английские.

## Ссылки

Те же, что у русского языка: домашняя страница `https://github.com/jacks553/waysplit`, поддержка `https://github.com/jacks553/waysplit/issues`, политика `https://jacks553.github.io/waysplit/privacy.html`.
