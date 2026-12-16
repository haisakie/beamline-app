<p align="center"><img src="assets/icon.svg" width="96" alt="Beamline"></p>

# Beamline

Beamline is an open-source browser that sends the video you're watching to your TV. Browse on your computer and press **Send to TV**. Your TV then plays the website's own video stream, so nothing is re-compressed and the TV gets the same quality the site sends.

![Beamline playing a video on the TV](assets/screenshots/playing.png)

**Official download:** [haisakie.github.io/beamline-web](https://haisakie.github.io/beamline-web), or this repository's [Releases](../../releases) page.

- **Windows:** `Beamline.exe` is one file with nothing to install. Download it and double-click it.
- **Mac:** open `Beamline-mac-*.dmg` and drag Beamline into Applications.
- **Android phones:** `Beamline-android.apk`. Open it on your phone and allow installing from your browser or Files app when Android asks.
- **Roku:** `beamline-roku.zip` gets installed on your TV once (see below).

## What it does

**Finds the real video.** Beamline watches what a page downloads and picks out the actual stream: a video file, an HLS playlist or a DASH manifest. It skips ads, previews and individual pieces of the stream. When it finds one, the **Send to TV** button lights up and shows what it found, for example *1080p, 30 fps, H.264*.

**Keeps the original quality.** When you press Send, the TV gets the website's own video bytes:
- **Best version, locked in.** Streams that offer several qualities are locked to the best one your TV can decode. The Roku channel tells Beamline exactly what the TV can play (4K, HDR, HEVC, VP9, AV1).
- **Works on sites you're signed in to.** Some sites only give video to a signed-in browser. For those, Beamline's relay passes the stream to the TV over your home network with your sign-in, byte for byte.
- **No re-encoding** happens anywhere.

**Lets you turn off the computer.** The bar at the bottom shows *Safe to turn off your PC* when the TV is fetching the video itself. It shows *Keep your PC on* when the video goes through the computer.

**Beamline Shield blocks the tricks, not just the lists.** On top of the filter lists below, Shield stops what bad sites *do*, whoever they are:
- **Pop-ups and pop-unders:** a new tab only opens if you clicked a link to that address. Clicking a video can't spawn an ad tab.
- **Redirects you didn't click:** stopped, with an **Allow and go** button for the rare legitimate one. Returning to a site you came from (for example after signing in with Google) still works.
- **Invisible click-traps** laid over videos are removed, so your click lands on the real button.
- **Program downloads** (.exe, .msi, .bat, .scr and more) that start without your click are cancelled.
- **Notification, location and camera prompts** are refused automatically.
- The shield button shows what was blocked on the page, with an on/off switch per site.

**Blocks ads like Brave does.** Beamline uses the full uBlock Origin and EasyList filter sets: ads, trackers, cookie banners and other annoyances, and malware, phishing and scam sites. It also hides the empty boxes ads leave behind, and runs filter scripts that defuse in-page ads and anti-adblock walls. The same rules block pop-ups, pop-unders and redirects to ad or scam pages. A count of what was blocked shows in the address bar.

**A VPN like Cloudflare's WARP app, built in.** Click **VPN** and **Connect**. Two modes, as in Cloudflare's app:
- **Traffic and DNS:** everything the browser loads goes through Cloudflare WARP, so sites see a Cloudflare address near you.
- **DNS only:** website lookups go privately to 1.1.1.1; everything else is direct.

Only Beamline's browser uses it, not the rest of your computer. If WARP drops while it's on, a kill switch pauses pages instead of leaking your real address. Videos sent to a TV while it's on go through your PC, so the site sees the same address. WARP can't make you appear in another country (it picks the Cloudflare location nearest you). Beamline signs up with WARP the way the open-source wgcf tool does, because Cloudflare has no official sign-up for other apps; WireGuard runs inside Beamline through [wireproxy](https://github.com/windtf/wireproxy), built from source on every release.

**Picks up where you left off.** Your tabs reopen when you start Beamline. The start page has **Continue watching** for everything you've sent to a TV: click one to reopen the page, jump the video to where you stopped, and resume it on the TV.

**Lets you browse from the couch.** Choose a Roku and click **Browse with the TV remote**, or press **OK** on the Beamline screen on the TV. The TV shows this browser, and the Roku remote drives it:

| Roku remote | Does |
| --- | --- |
| Arrows | Move the highlight between links and buttons (scrolls when there's nothing further) |
| OK | Select; on a text box, opens the TV keyboard (voice typing works too) |
| Back | Go back a page; on the first page, return to the Beamline screen |
| Rewind / Fast forward | Scroll up or down a screen |
| Play | Send the page's video to the TV |
| \* | Search or type a website |

Your computer shows the same page, so you can switch between mouse and remote at any time.

**Works with the smart TVs you have.** Beamline finds them on your Wi-Fi by itself:

| TV | How Beamline plays on it |
| --- | --- |
| Roku TVs and Roku sticks | The Beamline Roku channel (install once, below) |
| Chromecast, Google TV, Android TV, TVs with Chromecast built in | Google's built-in player, nothing to install |
| Samsung, LG, Sony, Vizio, Panasonic, Hisense and other DLNA smart TVs | The TV's built-in media player, nothing to install |

Some DLNA TVs can't play streaming playlists, so Beamline repackages those into one continuous stream. The video and audio are copied, not re-encoded.

**Controls the TV** from the computer: play, pause, ±10 seconds, seek, stop, and *Type on TV* for a Roku's on-screen keyboards.

| | |
| --- | --- |
| ![Start page](assets/screenshots/start.png) | ![Choosing a TV](assets/screenshots/tvs.png) |

## On your TV

The Roku app has its own home screen, driven by the remote:

- **Continue watching**, with pictures. Pick a show and it opens on your computer and plays on the TV, without you touching the computer (it does need to be on).
- **Browse the web** on the TV with the remote.
- **Watch Together**: start or join a room, see the code big on screen, read chat while you watch, and send reactions with the remote's ✱ button.

## On your phone (Android)

The Android app is the same idea in your pocket: browse, play a video, tap **Send to TV**.

- **Built on Firefox's engine (GeckoView)** with **uBlock Origin built in**, the full blocker, not a cut-down list. Firefox's strict tracking protection and Safe Browsing are always on. Pages can't open pop-ups you didn't tap, can't bounce you into the Play Store, and can't ask for notifications, location or the camera.
- **WARP for Beamline only.** Tap **VPN** to send Beamline's traffic through Cloudflare WARP, using Android's VPN service (you'll see a key icon). Your other apps aren't affected, and your TVs stay reachable.
- **Sends to the same TVs:** the Beamline Roku channel, Chromecast and Google TV, and DLNA smart TVs (Samsung, LG, Sony and others).
- **Sign-ins and quality stay the same as on the PC.** Plain public video files go straight to a Roku, so the phone can sleep. Everything else goes through the phone's relay, with your sign-in and WARP, locked to the best quality the TV can show. A notification shows while the phone is relaying.
- **Continue watching** on the start page reopens what you sent to the TV.

## What it never does

- **Never breaks copy protection.** Netflix, Disney+, Hulu, Max, Prime Video and other DRM services can't be sent. Use their own TV apps.
- **Never re-encodes video.** The tests check that what reaches the TV matches the original byte for byte.
- **Never sends your data anywhere** except to the websites you visit and to your own TV.
- **Never opens the relay to the internet.** It only answers devices on your home network, and each video gets its own unguessable link.

Automated tests check these on every build (see [SECURITY.md](SECURITY.md)).

## Set up your Roku

Only Rokus need this. Chromecast and DLNA smart TVs work as they are.

**Add the Beamline app to your Roku:** sign in at [my.roku.com/account/add/C2GH9QV](https://my.roku.com/account/add/C2GH9QV) with the Roku account your TV uses, and confirm. Beamline appears on your Roku's home screen within a few minutes (or right away after **Settings > System > System update > Check now**).

**Or install it yourself in developer mode** (about 5 minutes):

1. **Turn on developer mode.** On the Roku remote, press **Home ×3, Up ×2, Right, Left, Right, Left, Right**. Accept the screen that appears and set a password. The Roku restarts and shows its address, for example `http://192.168.1.20`.
2. **Let Beamline control the TV** (either way of installing). Go to **Settings > System > Advanced system settings > Control by mobile apps > Network access**. Choose **Permissive** if it's offered.
3. **Install the channel.** Open the Roku's address in a web browser and sign in as `rokudev` with your password. Upload `beamline-roku.zip` from the [Releases](../../releases) page, then click **Install**. The Beamline screen appears on the TV.
4. **Recommended:** turn on **Settings > Display type > Auto-adjust display refresh rate**, so movies don't judder.

## Use it

1. Open Beamline on your computer and click the TV button. TVs on your Wi-Fi appear automatically. If Windows asks whether to let Beamline use your network, choose **Allow** (for private networks). Otherwise it can't find your TVs.
2. Go to a site and play a video. **Send to TV** lights up.
3. Press it. The TV starts playing, and the video on your computer pauses.

On the Roku remote: **Back** stops the video, **\*** turns captions on or off, and play, pause, rewind and fast-forward work as usual.

## Updates

**The PC app updates itself.** Beamline checks this repository's releases when it starts and every few hours.
- **Windows:** the new `Beamline.exe` downloads in the background and is checked against the release's SHA-256 before it's swapped in. Next time you open Beamline, it's the new version. **Restart to update** does it right away. If the check fails, nothing is changed.
- **Mac:** a button opens the download page.

**The TV app updates too.** The PC app carries the newest Beamline TV app. When a Roku in developer mode checks in with an older one, Beamline installs the new one on it. That needs the Roku's developer password once, which Beamline stores encrypted on your PC. Store installs are updated by Roku itself.

## Verify your download

Every release lists the SHA-256 of `Beamline.exe` and every other file in `SHA256SUMS.txt`. Each file also has a **build attestation**: signed proof from GitHub that it was built from this repository's public code. To check one, install the [GitHub CLI](https://cli.github.com) and run:

```
gh attestation verify FILE --repo haisakie/beamline-app
```

## Build it yourself

You need [Node.js](https://nodejs.org) 20 or newer.

```
cd pc
npm install
npm start
```

**Run the tests** (FFmpeg makes the test videos):

```
sh pc/test/make-fixtures.sh /tmp/beamline-fixtures
cd pc && FIXTURES=/tmp/beamline-fixtures npm test
```

**Package the Roku channel:**

```
cd roku && zip -r ../beamline-roku.zip manifest source components images
```

`npm run shots` retakes the screenshots in this README with a pretend TV, so no Roku is needed.

## Releasing (maintainers)

1. Push to `main`. The **Build and test** workflow runs the tests, builds the Windows and Mac apps and packages the Roku channel.
2. Create and push a tag like `v0.1.0`. The workflow publishes a release with the apps, `beamline-roku.zip`, `SHA256SUMS.txt` and the build attestations.
3. Edit the release notes' "What changed".

## Signing

Unsigned apps trigger warnings: Windows SmartScreen ("Windows protected your PC") and macOS Gatekeeper. Signing with a code-signing certificate on Windows, or an Apple Developer ID on Mac, removes them. Add the certificates as repository secrets and drop `CSC_IDENTITY_AUTO_DISCOVERY` from `.github/workflows/build.yml`.

## What's next

See [ROADMAP.md](ROADMAP.md): a VPN (Cloudflare WARP or your own provider), mirroring for sites with no stream, Chromecast and smart TVs, and browsing on the TV with no computer needed.

## Privacy

Beamline collects nothing. See [PRIVACY.md](PRIVACY.md).

## License

[AGPL-3.0](LICENSE). The DM Sans font is under the [SIL Open Font License](pc/src/renderer/assets/DMSans-OFL.txt).
