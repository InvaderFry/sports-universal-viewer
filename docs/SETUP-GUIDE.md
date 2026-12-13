# Fantasy Hub: step-by-step setup for non-technical people

This guide gets **your own private copy** of Fantasy Hub running: one screen showing all your ESPN fantasy football matchups with live scores, on your phone, iPad and computer.

- **Cost:** free. Everything here uses free plans; no credit card is needed for the app itself. Cloudflare's security step may ask for one, but the free plan doesn't charge.
- **Time:** about 45 minutes, once.
- **Do I need to install anything or type commands?** No. Everything happens in your web browser.
- **What you need:**
  - A computer with **Google Chrome** or **Microsoft Edge**. Step 7 uses a Chrome/Edge feature to copy your ESPN login.
  - Your **ESPN** login (the one you use for fantasy).
  - An **email address** you can check right away (for login codes).

> **Tip:** Screens on these websites change from time to time. If a button has a slightly different name than written here, look for the closest match. The order of steps stays the same.

### Words you'll see

| Word | What it means here |
|---|---|
| **GitHub** | A website that stores the app's code. You'll make your own copy there. |
| **Cloudflare** | The company that runs your copy of the app on the internet for free. |
| **Secret** | A private setting (like a password) that you type into Cloudflare or GitHub. Nobody can read it back, not even you. |
| **Deploy** | Putting the latest version of the app online. |

---

## Part 1: Make your own copy of the code (GitHub)

1. Go to **https://github.com** and create a free account (or sign in).
2. Open the Fantasy Hub project page (the link you were given, like `https://github.com/OWNER/sports-universal-viewer`).
3. Click **Fork** (top right). On the next screen, leave everything as is and click **Create fork**.
   - You now have your own copy at `https://github.com/YOUR-NAME/sports-universal-viewer`. **Use this copy for the rest of the guide.**
4. In your copy, click the **Actions** tab (along the top).
5. If you see a message like *"Workflows aren't being run on this forked repository"*, click the green **I understand my workflows, go ahead and enable them** button.

✅ **Done when:** your copy's **Actions** tab no longer shows that warning.

---

## Part 2: Create your Cloudflare account

1. Go to **https://dash.cloudflare.com/sign-up** and create a free account. Confirm your email if asked.
2. In the left menu, click **Workers & Pages** (it might be under **Compute (Workers)** or **Build**).
3. If Cloudflare asks you to choose a **workers.dev subdomain**, type a name you like (for example `jamie-sports`) and confirm. This becomes part of your app's web address.
   - If it doesn't ask, you already have one, which is fine.
4. Find your **Account ID**. On the **Workers & Pages** page, look on the right side for **Account ID**, and click the copy icon next to it. (It's also on your account's home page, bottom right.)
5. Paste the Account ID somewhere temporary (a note on your computer). It looks like `6d109caf8c6311e9286857b9d81c5741`.

✅ **Done when:** you have your **Account ID** saved in a note.

---

## Part 3: Create a key that lets GitHub put the app on Cloudflare

1. In Cloudflare, click your **profile icon** (top right) → **My Profile** → **API Tokens** (left side).
2. Click **Create Token**.
3. Find the template called **Edit Cloudflare Workers** and click **Use template** next to it.
4. Scroll to **Account Resources**: make sure it says **Include** → your account (it usually already does).
5. Scroll to **Zone Resources**: choose **Include** → **All zones** (or "All zones from an account" → your account). You don't need a website of your own; this just has to be filled in.
6. Scroll to the bottom and click **Continue to summary**, then **Create Token**.
   - *If **Continue to summary** does nothing:* scroll up and look for a box that still says **Select…**. Every row must have a choice.
7. Cloudflare shows the token **once**. Click **Copy** and paste it into your note.

✅ **Done when:** you have a long token in your note. Keep it private: anyone with it can change your Cloudflare apps.

---

## Part 4: Give GitHub the two values from your note

1. Go back to **your copy** on GitHub (`https://github.com/YOUR-NAME/sports-universal-viewer`).
2. Click **Settings** (the tab along the top of *your copy*, not your personal account settings).
3. In the left menu: **Secrets and variables** → **Actions**.
4. Make sure the **Secrets** tab is selected (not "Variables"), then click the green **New repository secret**.
5. Add the first secret:
   - **Name:** `CLOUDFLARE_API_TOKEN`
   - **Secret:** paste the token from Part 3
   - Click **Add secret**.
6. Click **New repository secret** again and add the second one:
   - **Name:** `CLOUDFLARE_ACCOUNT_ID`
   - **Secret:** paste the Account ID from Part 2
   - Click **Add secret**.

✅ **Done when:** the page lists both names under **Repository secrets**. Type the names exactly as shown, in capitals with underscores.

---

## Part 5: Put the app online (first deploy)

1. In your copy on GitHub, click the **Actions** tab.
2. On the left, click **CI**.
3. On the right, click **Run workflow** → make sure **Branch: main** is selected → click the green **Run workflow**.
4. Wait about 2 minutes, refreshing the page now and then. A run appears; wait for a green ✓ next to it.
   - A red ✗? Click it, then click **deploy** to see what went wrong. The most common cause is a typo in one of the two secret names from Part 4.
5. Back in Cloudflare → **Workers & Pages**, you should now see an app called **fantasy-hub**. Click it.
6. Find its web address. It looks like `https://fantasy-hub.YOUR-SUBDOMAIN.workers.dev`. Copy it into your note.

If you open that address now, you'll see the app with a yellow **"Setup isn't finished"** message and no scores. That's expected: it won't show any data until Parts 6 and 7 are done.

✅ **Done when:** **fantasy-hub** appears in Cloudflare and you have its web address.

---

## Part 6: Lock the app so only you can open it

This puts a login screen in front of the app. Only your email address can get in, using a one-time code emailed to you.

### 6a. Turn on Cloudflare Zero Trust (one time)
1. In Cloudflare's left menu, click **Zero Trust**.
2. If this is your first time, it asks you to:
   - **Choose a team name**: any name, e.g. `jamie-team`. **Write it in your note.** You'll need it later.
   - **Choose a plan**: pick **Free**. It may ask for a payment method even for the free plan; the free plan isn't charged.
3. Already set up and don't remember your team name? In Zero Trust go to **Settings** and look for **Team domain** (or **Custom pages**). It shows `something.cloudflareaccess.com`. Your team name is the `something` part.

### 6b. Create the login screen for your app
1. In Zero Trust, open **Access** (sometimes **Access controls**) → **Applications** → **Add an application**.
2. Choose **Self-hosted**.
3. Fill in:
   - **Application name:** `Fantasy Hub`
   - **Session duration:** `1 month`, so you don't have to log in often.
   - **Domain / Public hostname:** your app's address from Part 5, **without** `https://`. For example: `fantasy-hub.jamie-sports.workers.dev`. If the form has separate boxes, put `fantasy-hub` as the subdomain and `jamie-sports.workers.dev` as the domain.
4. Click **Next** (or go to the **Policies** section) and **add a policy**:
   - **Policy name:** `Only me`
   - **Action:** `Allow`
   - Under **Include**, pick **Emails** and type **your email address**.
5. Click **Next** until you reach the end, keeping the defaults (the login method **One-time PIN** is fine), then **Save** / **Add application**.
6. Open the application you just made (click its name in the list). Find **Application Audience (AUD) Tag**, a long string of letters and numbers (often on the **Overview** or **Basic information** tab). **Copy it into your note.**

✅ **Done when:** your note has your **team name** and the **AUD tag**.

---

## Part 7: Give the app your settings (6 secrets)

### 7a. Collect your ESPN details (on a computer, in Chrome or Edge)
**Your league IDs:**
1. Go to **https://fantasy.espn.com**, log in, and open one of your leagues.
2. Look at the web address bar. It contains `leagueId=` followed by numbers, e.g. `...?leagueId=467688&...`. **Copy just the numbers** (`467688`).
3. Repeat for each league. You'll end up with something like `467688, 1432513303, 82802875`.

**Your ESPN login cookies** (these let the app read your private leagues):
1. While on **fantasy.espn.com** and logged in, press **F12** (Mac: **Cmd + Option + I**). A panel opens.
2. At the top of that panel, click **Application**. If you don't see it, click **»** to find it.
3. On the left, under **Storage**, open **Cookies** and click **https://fantasy.espn.com** (or **https://www.espn.com**).
4. In the list, find the row named **SWID**. Click it; its value appears at the bottom. It looks like `{1A2B3C4D-....}`. Copy it **including the curly brackets `{ }`**.
5. Find the row named **espn_s2**. Click it and copy its (very long) value.

> These two values work like your ESPN password. Only paste them into Cloudflare in the next step, never into email or chat.

### 7b. Add the six secrets to your app in Cloudflare
1. In Cloudflare: **Workers & Pages** → click **fantasy-hub** → **Settings** tab → **Variables and Secrets**.
2. For each row below, click **+ Add**, set **Type** to **Secret**, and enter the name and value. Use **Secret**, not "Text": Text values are erased the next time the app updates.

| Name (type exactly) | Value |
|---|---|
| `ALLOWED_EMAIL` | Your email address, the same one you put in the "Only me" policy |
| `ACCESS_TEAM` | Your Zero Trust **team name** from Part 6a (just the name, e.g. `jamie-team`) |
| `ACCESS_AUD` | The **AUD tag** from Part 6b |
| `LEAGUE_IDS` | Your league numbers separated by commas, e.g. `467688, 1432513303, 82802875` |
| `ESPN_SWID` | The SWID value, **with** the `{ }` |
| `ESPN_S2` | The espn_s2 value |

3. Click **Deploy** (or **Save and deploy**) when you're done.

You don't need to say which team is yours, what the leagues are called, or how they score. The app works that out from ESPN.

✅ **Done when:** all six names show under **Variables and Secrets**, each with a hidden value.

---

## Part 8: Open it and put it on your home screen

1. On your phone or iPad, open your app's address (e.g. `https://fantasy-hub.jamie-sports.workers.dev`).
2. You'll see a Cloudflare login page. Enter **your email**, then type in the **code** that arrives by email.
3. You should see a card for each of your leagues. 🎉
4. **Install it like an app:**
   - **iPhone / iPad:** in **Safari**, tap the **Share** button (square with an arrow) → **Add to Home Screen** → **Add**. Open it from the new icon; you'll log in once more inside the app.
   - **Android:** in **Chrome**, tap **⋮** → **Add to Home screen** / **Install app**.

### Using it
- **Season** shows your record and scoring trends through the week you picked. Choose a league or tap a week to open its report. Check **Compare previous season** to compare weeks with data in both years. First loads may take a little time. Missing leagues can make a record incomplete. If ESPN limits requests, you can still view loaded weeks. Wait a few minutes and tap **Retry** to continue.
- **Customize dashboard** lets you move sections with the arrows, fit more cards on screen, pick a close-game margin and give favorite leagues more weight. These choices stay on that device.
- **Matchups:** each league's score, how much you're up or down, the projection, and how many players each side has left. Tap a card to see both lineups.
- **Plays:** observed scoring changes across leagues. Pick a past week to see saved changes after rollover. Earlier weeks may have no saved plays.
- **Rooting:** every player you care about this week, and whether he helps or hurts you in each league.
- **To Win:** see which starters are still playing or waiting to play and how many net points the trailing side needs to take the lead.
- **Recap:** see top and bottom starters, bench alternatives, player impact, lead changes, biggest swings and final margins. Changes are recorded when the dashboard refreshes during the week. Use the week menu to revisit a saved recap.
- **Week menu** (top left): look back at earlier weeks.
- **☕ button:** keeps the screen on during games.
- **◐ button:** switches Auto / Light / Dark appearance.

### Understanding score warnings

- Tap **Check scores** on a matchup, then expand **ESPN totals differ** to see which figures disagree. Give ESPN a refresh to catch up. If they still differ, compare the same week in ESPN FantasyCast.
- In **Recap**, tap the observation count for refresh times and gaps during games. A gap means plays could be missing. A blank scheduled fetch time can also mean the app already had fresh scores.
- **Final score changed** shows the first and latest final scores. ESPN may update a result after a game. The app cannot tell why a result changed.

### Game-day checks

- Open Fantasy Hub and ESPN before kickoff. Leave Fantasy Hub open and check that scheduled starters move to playing and that the next score change appears.
- Put Fantasy Hub in the background during a game. Reopen it after an ESPN score change and check that the next refresh updates the score and Rooting.
- When the week rolls over, check that the live dashboard follows the new week. Use the week menu to compare the preceding week's final score and recap.
- In week two of a two-week playoff round, compare the cumulative margin and the week-two starters separately against ESPN.

---

## If something isn't working

| What you see | What to do |
|---|---|
| Yellow **"Setup isn't finished: …"** message | It names the missing setting. Add it in Cloudflare (Part 7b) as a **Secret**, then close and reopen the app. |
| **"Your session ended. Log in again"** | Tap **Log in again**. If it keeps coming back, check that `ALLOWED_EMAIL` is exactly the email in your "Only me" policy (Part 6b), and that `ACCESS_TEAM` / `ACCESS_AUD` match Part 6. |
| The Cloudflare login page never emails you a code | Check spam. In Zero Trust → **Settings** → **Authentication**, make sure **One-time PIN** is listed as a login method. |
| A card says **"ESPN login expired"** | Your ESPN cookies changed (this happens if you log out of ESPN, or every few months). Repeat Part 7a for **SWID** and **espn_s2**, then in Cloudflare edit `ESPN_SWID` and `ESPN_S2` with the new values. |
| A card says **"Can't reach ESPN"** | Usually ESPN is briefly down. The app retries by itself; wait a few minutes. |
| A card says **"Unexpected ESPN data"** | Usually the app can't find *your* team in that league. Check that `ESPN_SWID` is from the ESPN account that owns a team there, copied **with** the `{ }`. Also check that league's number in `LEAGUE_IDS` (the digits after `leagueId=`). |
| The GitHub **Run workflow** finished with a red ✗ | Click the run → **deploy** to read the error. Usually a typo in `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` (Part 4), or the token was created without a choice in **Zone Resources** (Part 3). |
| You set a secret as **Text** by mistake | Delete it and add it again as **Secret**. |

## Keeping it running

- **Weekly updates are automatic.** From September through January, the deployed Worker checks for games every two minutes, even when the app is closed. This uses part of your Cloudflare allowance. See [background score collection](SETUP.md#background-score-collection) to check or disable the schedule.
- **Alerts are optional.** Open Game-day alerts and choose events and leagues. Device notifications require browser permission and can show scores on your lock screen. Keep the dashboard visible for live alerts. Closing the app stops notifications.
- **New season:** it switches seasons on its own. If you join new leagues, edit `LEAGUE_IDS`.
- **Getting updates:** when the original project adds features, open your copy on GitHub and click **Sync fork** → **Update branch**. Then go to **Actions** → **CI** → **Run workflow** to put the new version online (Part 5). Reopen the app to see it.
- **Sharing:** this setup is for **one person**. To let someone else use it, they should follow this guide with their own accounts. Don't add other people to your "Only me" policy: everything shows *your* leagues and teams.
