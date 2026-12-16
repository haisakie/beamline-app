# Putting Beamline in the Roku Channel Store

Right now people add Beamline with a private link (`my.roku.com/account/add/C2GH9QV`). A public
listing means anyone can find it by searching "Beamline" on their Roku. Roku reviews every public
app, which usually takes one to three weeks. Only the account owner can submit, at
[developer.roku.com](https://developer.roku.com).

## 1. Build the package

Roku only accepts apps packaged (signed) on a Roku in developer mode. You do this once per version.

1. Put the newest `beamline-roku.zip` on your Roku. Beamline on your PC does this automatically
   for Rokus in developer mode, or you can upload it at `http://<your-roku-ip>` (user `rokudev`).
2. **First time only:** make a signing key. On a computer, `telnet <your-roku-ip> 8080`, type
   `genkey`, and save the **password** and **DevID** it prints somewhere safe. You need the same key
   for every future update.
3. At `http://<your-roku-ip>`, open **Packager**. Enter the app name `Beamline/0.9.0` and the
   password from step 2, then click **Package**. Download the `.pkg` file.

## 2. Create the listing

At developer.roku.com, go to **Manage my channels** (or the Beamline beta app you already have) and choose **Add channel** › **SDK**.

| Field | What to enter |
| --- | --- |
| Name | Beamline |
| Category | Utilities (Web Video) |
| Short description (≤ 50) | Send videos from your phone or PC to your TV |
| Description | Beamline sends the video you're watching in the Beamline app on your Android phone or Windows/Mac computer to your TV, in its original quality and with no screen-mirroring lag. Browse the web on your TV with the remote, pick up where you left off from Continue watching, and use Watch Together to watch at the same moment as friends anywhere, with chat and reactions. Beamline is free and open source, and it collects nothing. Requires the free Beamline app on a phone or computer on the same Wi-Fi. |
| Keywords | cast, send to tv, web video, watch together, browser |
| Poster (FHD 540×405) | `assets/roku-store/poster-540x405.png` |
| Poster (HD 290×218) | `assets/roku-store/poster-290x218.png` |
| Screenshots | `assets/roku-store/screenshot-home.png`, `screenshot-together.png`, `screenshot-ready.png` |
| Privacy policy URL | https://github.com/haisakie/beamline-app/blob/main/PRIVACY.md |
| Terms URL | https://github.com/haisakie/beamline-app/blob/main/LICENSE |
| Support email | (your email) |
| Audience | General, not directed at children |
| Monetization | None (free, no ads, no in-app purchases) |
| Package | the `.pkg` from step 1 |

## 3. Certification checklist (Roku tests these)

- [x] Starts in under 15 seconds and reports `AppLaunchComplete` when the home screen is ready.
- [x] **Back** on the home screen exits the app; **Back** elsewhere goes back one step.
- [x] Deep links with no video (from Roku search) open the home screen instead of failing.
- [x] Works on HD and FHD TVs (designed at 1920×1080, Roku scales it for HD).
- [x] No crashes when there's no network or no PC: it shows "Looking for Beamline on your computer".
- [x] Captions: the remote's ✱ button (or the CC button in Watch Together) turns them on and off.
- [ ] Test on a real Roku with **Settings › System › Advanced › Developer** before submitting, and
      fix anything Roku's **Static Analysis** tool flags (it runs when you upload the package).

Tell Roku's reviewers this in the "Testing instructions" box. They can't test Beamline without the companion app:

> Beamline is a companion app. To test: install Beamline on a Windows PC from
> https://github.com/haisakie/beamline-app/releases/latest on the same network as the Roku, open
> any page with a video (for example https://test-videos.co.uk), press play, then click Send to TV
> and choose this Roku.

## After it's approved

Updates use the same steps: package the new version with the same key, then upload it under
**Package upload** in the listing. Beamline on PCs updates Rokus in developer mode automatically.
Store installs update through Roku.
