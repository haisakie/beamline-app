# Security

## How Beamline handles your data

- **The relay only talks to your home network.** It refuses any connection that doesn't come from a private address (192.168.x.x, 10.x.x.x, 172.16–31.x.x and the like). Each video gets a random 24-character session ID, and only links that carry it work.
- **Your sign-ins stay on your computer.** For sites you're signed in to, the relay fetches each piece of the video with your browser's cookies and passes only the video to the TV. Cookies are never sent to the TV.
- **Nothing is uploaded.** Beamline talks to the websites you visit, to your Roku and, once a day, to the ad blocker's filter-list download.
- **Pages can't reach the app.** Web pages run in a separate, sandboxed browser session. They can only report which video is playing.
- **Copy protection is never bypassed.**

## What the tests check on every build

- Video passes through the relay byte for byte.
- A site that needs a sign-in rejects requests without it, and the relay supplies it.
- Jumping ahead (range requests) returns exactly the right bytes.
- The relay locks to the best quality the TV can decode, never more than it can play.
- Ads and stream pieces are never picked as "the video".

## Reporting a problem

Please open a private security advisory on this repository (Security > Report a vulnerability) rather than a public issue.
