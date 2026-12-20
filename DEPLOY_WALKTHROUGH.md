# Project Maria — Deploy to a GCP VM (Beginner Walkthrough)

> A complete, step-by-step guide to running this app on a small Google Compute Engine VM with automatic deploys on every push to `main`. Written for someone new to Google Cloud. For the terse command reference, see [DEPLOY.md](DEPLOY.md).

**What's in this guide**

1. How this works & what you need
2. Step 1 — Sign in, pick your project, open Cloud Shell
3. Step 2 — Run the one-command setup
4. Step 3 — Add your API keys
5. Step 4 — Deploy and verify
6. Step 5 — Point Linq at it (and optional domain/Gmail)
7. Everyday use, troubleshooting & handing off

---

## How this works & what you need

Before you touch a single command, let's get the shape of this thing in your head. It's simpler than most "deploy to the cloud" guides make it sound — there's one server, one config file, and a push-to-deploy loop you already know from tools like Vercel or Netlify.

> This is the **click-by-click walkthrough** that expands on the terse [DEPLOY.md](DEPLOY.md) runbook. If you've done a few GCP deploys before, DEPLOY.md is the faster path; this page is for doing it the first time without surprises.

### The mental model (read this first)

Picture **one small computer that's always on**, sitting in a Google data center. On that computer, two programs run side by side inside Docker containers:

- **your app** — Project Maria itself, listening on port `8080`
- **Caddy** — a tiny reverse proxy in front of it that automatically gets a free HTTPS certificate and forwards traffic to the app

That's the whole server. The push-to-deploy part works like this: **when you `git push` to `main`, GitHub Actions builds a fresh Docker image, uploads it to Google's image storage, then connects to the VM through Google's IAP tunnel (it's still SSH — but the SSH port is closed to the public internet) and tells it to pull the new image and restart.** If the new version doesn't answer `/health`, the deploy fails loudly and the old version keeps running. So a green checkmark in the Actions tab genuinely means "it's live and serving."

If you've used Vercel, this is the same feeling — push to ship — except instead of an ephemeral serverless function, you get a **persistent always-on server**. That distinction matters here.

### Why a VM and not "serverless"

Project Maria isn't just a webhook that wakes up when a message arrives. It runs **background work on a timer** — a sweeper that watches deadlines and an email poller — even when nobody is texting. Serverless platforms (Cloud Run and friends) spin down to zero when idle and bill per request, which fights with always-on background jobs and tends to cost more for a service that's meant to stay awake. A single tiny VM that's always running is both **cheaper** and a **better fit** for the always-on poller/sweeper. (As a bonus, this path needs no public `allUsers` permission, which is one fewer thing an org policy can block — more on that below.)

### Prerequisites checklist

You need all of these before you start.

- [ ] **A Google Cloud project with billing enabled**, and your account has **Owner** on it. (Billing must be on even though the bill is tiny — Compute Engine won't create a VM otherwise.)
- [ ] **Push access to the GitHub repo** `rivianpratama/Project-Maria`.
- [ ] **A Linq Blue `LINQ_API_TOKEN`** (from the Linq Blue dashboard) and the bot's phone number(s) in E.164 format, e.g. `+15551234567`.
- [ ] **API keys** you'll paste into the VM later. Four are **required**: `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `LINQ_API_TOKEN`, and `LINQ_AGENT_BOT_NUMBERS` (comma-separated E.164). These four are exactly what the setup script's closing message tells you to fill in. Optional integrations (Supabase, Gmail OAuth, DealMachine, OpenAI) can be added later.

> [!WARNING]
> **Owner, not just Editor.** The setup script grants IAM roles to the two service accounts (`gcloud projects add-iam-policy-binding`) and creates a service-account key. Modifying a project's IAM policy needs `resourcemanager.projects.setIamPolicy`, which the **Editor** role does *not* include — so with Editor alone the script will fail at the "Roles for the CI deployer" step. Use **Owner**, or have an admin add **`roles/resourcemanager.projectIamAdmin`** on top of Editor.

> Note: You do **not** need to install the `gcloud` CLI, Docker, or anything else on your laptop. Almost everything runs in **Cloud Shell** (a browser terminal). The only thing you do locally is `git push` — and you can even do that from Cloud Shell. You'll need accounts (and payment methods) for **GCP** and for the **API providers** you use (Anthropic, OpenRouter, Linq); each is a separate signup. Those API bills are separate from hosting — see costs below.

### Mini glossary (skim it, refer back as needed)

| Term | What it means here |
|---|---|
| **GCP Project** | The container for all your Google Cloud resources and billing. Has an ID like `YOUR_PROJECT_ID`. |
| **Billing** | The payment account linked to the project. Must be enabled; the bill is small (see costs). |
| **IAM** | "Identity and Access Management" — who/what is allowed to do what. |
| **Service Account** | A non-human "robot" identity. We use two: `gh-deployer` (GitHub Actions uses it to deploy) and `maria-vm` (the VM uses it to pull images). |
| **Artifact Registry** | Google's private store for your built Docker images. GitHub pushes images here; the VM pulls from here. |
| **Compute Engine VM** | The always-on virtual machine that runs your containers. Ours is an `e2-micro` running Debian 12. |
| **Docker / Compose** | Docker packages the app into an image; Compose runs the app + Caddy together from one `docker-compose.yml`. |
| **Caddy** | The reverse proxy that auto-provisions Let's Encrypt HTTPS and forwards to the app on `:8080`. |
| **IAP** | "Identity-Aware Proxy" — Google's secure tunnel. SSH to the VM only works through it; port 22 is closed to the public internet. Every deploy and your one `.env` edit go through this tunnel. |
| **Cloud Shell** | A free browser-based terminal in the GCP console with `gcloud` and `gh` pre-installed. Your main workspace. |
| **nip.io** | A free DNS trick: `<VM_IP>.nip.io` resolves straight to your VM's IP, giving Caddy a real hostname to get a cert for — no domain purchase needed. |

### What it costs (realistic)

| Setup | ~Monthly (hosting only) |
|---|---|
| `e2-micro` (free-tier eligible) + external IP | **~$3** |
| `e2-small` (more RAM) + external IP | **~$15** |

The `e2-micro` compute itself falls under Google's Always-Free tier in US regions (`us-central1`, `us-east1`, `us-west1`). But here's the gotcha worth internalizing:

> [!WARNING]
> The **external IPv4 address is NOT free**, even on a free-tier VM. Google charges about **$0.004/hour** for an in-use external IP — roughly **$3/month** — while the VM is running. That ~$3 is essentially your entire bill on the `e2-micro` plan. (This setup uses an **ephemeral** IP, not a reserved/static one, so you're only charged while the VM runs; the "idle IP" charge that applies to a *stopped* instance only hits **static reserved** IPs, which we don't create.) Stepping up to `e2-small` (about $12/mo of compute) plus the IP lands you near **~$15/mo**.

> Note: These figures cover **hosting only**. Your **Anthropic, OpenRouter, and Linq API usage is billed separately** and is usually the larger line item. Budget for that independently.

### GO / NO-GO: one org-policy check

There is exactly one thing that can block this entire path. The setup script creates **one service-account key** (so GitHub Actions can authenticate to GCP). If your organization enforces the policy `constraints/iam.disableServiceAccountKeyCreation`, that key creation will fail.

> [!WARNING]
> If you hit a `FAILED_PRECONDITION` / "key creation is not allowed" error during setup, that policy is the cause. The fix: have a GCP **org admin** allow key creation for the `gh-deployer` service account, **or** switch CI authentication to Workload Identity Federation. (The good news: no public `allUsers` IAM is needed for this VM path, so that's one fewer blocker than the Cloud Run route.)

### The two surfaces you'll work in

Keep these straight — every command in this guide is labeled with where it runs:

1. **Cloud Shell** (browser) — where you run all `gcloud` and `gh` commands and the one-shot setup script. This is 95% of the work.
2. **The VM over SSH** — you'll connect here exactly once, to edit `/opt/maria/.env` and paste in your API keys. You reach it *through* Cloud Shell using an IAP tunnel (because port 22 is closed to the public internet — the same tunnel CI uses to deploy).

Plus **github.com**, where you push to trigger deploys.

### The map of what's ahead

Here's the whole journey in one breath: **In Cloud Shell, you'll authenticate `gh`, clone the repo, edit five values at the top of `deploy/gcp-setup.sh`, and run it.** That single script does the heavy lifting — it enables APIs, creates Artifact Registry, the two service accounts and their roles, the firewall rules, and the VM; then it bootstraps the VM over the IAP SSH tunnel (installing Docker, swap, registry auth, and scaffolding `/opt/maria/.env`), and wires up the GitHub secret and variables for you. **Then you SSH into the VM once — again through the IAP tunnel — to add your API keys, push to `main`, and verify with a `curl` to `/health`.** That's it.

**What "done" looks like at the end:** a **green Actions run** plus `curl https://<ip>.nip.io/health` returning a **200 / OK** response means Maria is live and serving on `/webhook`. (HTTPS can take a minute or two on the first deploy while Caddy fetches its certificate.)

> Note: A quick orientation check before you dive in — run this in **Cloud Shell** to confirm your tools and identity:
>
> ```bash
> # Cloud Shell
> gcloud --version && gh --version
> gcloud auth list
> ```
>
> **Success looks like:** version banners for both `gcloud` and `gh`, and your Google account shown as `ACTIVE` under `gcloud auth list`. In Cloud Shell you're authenticated automatically, so an `ACTIVE` account should already be there — you normally won't need `gcloud auth login`. (Only if that list is somehow empty, run `gcloud auth login` and follow the browser prompt.) You'll authenticate `gh` separately in the next section.

Once that checks out, you're ready for the one-command setup. Let's go.

---

## Step 1 — Sign in, pick your project, open Cloud Shell

Before you can run a single command, you need three things lined up: the right Google Cloud project, a billing account attached to it, and a terminal to work from. The good news is that Google Cloud gives you that terminal for free, right in your browser — no SDK to install on your machine. This step gets all three sorted and ends with one small login so the setup script can talk to GitHub on your behalf. Take it slowly; you only do this once.

> [!IMPORTANT]
> **You need Owner or Editor on the project — not Viewer.** The setup script you'll run in Step 2 (`deploy/gcp-setup.sh`) enables APIs, creates two service accounts and their IAM bindings, opens a firewall rule, creates the VM, and creates a service-account key. A Viewer-level account can sail through all of Step 1 — see the project, open Cloud Shell, log in `gh` — and then hit permission errors partway through Step 2, which is a frustrating dead end. If you only have Viewer, stop here and get the role first. One thing worth checking with the project Owner now: if the org enforces the policy `constraints/iam.disableServiceAccountKeyCreation`, the script's deploy-key step will fail in Step 2 — so it's good to know up front rather than be surprised.

### Sign in and pick the project — *github.com? no — the console*

**Surface: your browser (Google Cloud console)**

Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in with the Google account that has access to the client's project (Owner or Editor, per the note above).

At the very top of the page, just to the right of the "Google Cloud" logo, there's a **project picker** — a dropdown that shows the current project name (or says "Select a project" if none is chosen yet). Click it. A dialog opens listing the projects you can access.

- If the client's project is already there, select it.
- If you need to create one, click **New Project** in that same dialog, give it a name, and create it. (Project *names* are just labels; the *ID* is what matters — more on that next.)

> Note: If you expected a project but don't see it in the picker, it may not be shared with your account yet, or the list is truncated. Use the **Navigation menu (≡) → IAM & Admin → Manage resources** page and filter by name. Verify the exact menu path in your current console — Google occasionally relabels menu items.

**Success looks like:** the project picker at the top now shows the project you intend to deploy into, and the dashboard below it refreshes to that project's data.

### Find and copy the Project ID (not the name, not the number)

**Surface: your browser (Google Cloud console)**

This is the single most important value you'll copy in this whole guide — it goes straight into `deploy/gcp-setup.sh` as `PROJECT_ID`. Three different identifiers exist and they are **not** interchangeable:

| What | Looks like | Use it? |
|---|---|---|
| Project **name** | `Maria Prod` (your label, can repeat) | No |
| Project **number** | `123456789012` (all digits) | No |
| Project **ID** | `maria-prod-4821` (lowercase, often has a suffix) | **Yes — this one** |

The easiest place to read it is the **project picker** itself: open it again and the ID is listed right under each project's name — copy that exact string. If you'd rather use the Dashboard, open the project **Dashboard** (the Home/Welcome area from the Navigation menu ≡) and look at the **Project info** card, which shows **Project ID**.

> [!WARNING]
> The Project ID is globally unique and frequently has digits appended (e.g. `your-project-id-7f3a`), so it is rarely identical to the friendly name you typed. Copy it character-for-character. Putting the *name* or *number* into `PROJECT_ID` will make `gcloud config set project` fail later in Step 2.

Keep this value handy — that's your `YOUR_PROJECT_ID` everywhere below.

### Confirm billing is linked

**Surface: your browser (Google Cloud console)**

Even though this deploy is cheap (~$3–15/mo), Compute Engine and Artifact Registry won't enable without a billing account attached to the project.

Open the Navigation menu (≡) → **Billing**. (If you have access to multiple billing accounts, you may land on a chooser first.)

- If you see a billing overview with an account name and "This project is linked to the billing account…", you're set.
- If it says **This project has no billing account**, click **Link a billing account** and pick one. You need an existing billing account for this; if none exists, that's an account/admin task outside this guide — flag it to whoever owns the client's Google Cloud billing.

> Note: Verify the **Billing** label in your current console — it sits in the main Navigation menu. If your role can't view billing, ask the project Owner to confirm a billing account is attached; you don't strictly need billing-viewer access yourself, just the confirmation.

**Success looks like:** the Billing page shows your project linked to an active billing account (not "closed" or "none").

### Open Cloud Shell

**Surface: your browser → Cloud Shell**

Cloud Shell is a free, browser-based Linux terminal that Google runs for you. It comes with `gcloud`, `git`, and `gh` (the GitHub CLI) pre-installed, and `gcloud` is already authenticated to your Google account — so there's nothing to set up on your own laptop. `gh`, however, is a GitHub tool: it has no idea who you are on GitHub until you log it in, which is the very next step (these are two separate logins — Google ≠ GitHub). This is where you'll run `deploy/gcp-setup.sh` and every command in the next steps.

In the **top-right** of the console, click the **Activate Cloud Shell** icon — it looks like a terminal prompt: **`>_`**. A panel slides up from the bottom of the page. The first launch takes 10–30 seconds to provision; you may be asked to **Authorize** Cloud Shell to use your credentials — click **Authorize**.

You can confirm `gcloud` already knows who you are:

```bash
# Cloud Shell
gcloud auth list
```

This prints your credentialed accounts with the **active** one marked by a `*` — that should be your Google email. (`gcloud config get-value account` does the same thing in one line if you prefer.)

**Success looks like:** the panel shows a shell prompt such as `yourname@cloudshell:~ (your-project-id)$`, and the command above shows your Google account email as the active account.

> Note: Cloud Shell's home directory persists between sessions, but the VM and disk are ephemeral — if it's idle a long time it recycles. That's fine here; everything we do is re-runnable. Make sure the project shown in the prompt matches your Project ID (we'll also set it explicitly in Step 2, so don't worry if it shows a different default).

### Log in to GitHub once — `gh auth login`

**Surface: Cloud Shell**

Here's the one piece that isn't pure Google Cloud. The setup script you'll run next doesn't just build GCP resources — it also wires up your GitHub repo for CI/CD by setting the `GCP_SA_KEY` secret and the `GCP_PROJECT_ID` / `GCP_REGION` / `GCP_ZONE` / `GCP_VM_NAME` variables for you. To do that, the `gh` CLI inside Cloud Shell needs to be authenticated to GitHub. Cloud Shell signs you into *Google*, but it has no idea who you are on *GitHub* — so you authenticate `gh` yourself, one time, on this surface.

> [!NOTE]
> **This does not bind your GitHub to the client's GCP.** Authenticating `gh` here just lets the
> script set secrets/variables on *your own* repo — it's your GitHub login inside your own
> per-user Cloud Shell, and you can `gh auth logout` afterward. Nothing about your GitHub is
> registered in the client's GCP: CI authenticates with a service-account **key** (a credential
> *you* hold and *they* can revoke), **not** Workload Identity Federation.
>
> **Want zero GitHub footprint in Cloud Shell?** Skip `gh auth login` — run `gcp-setup.sh`
> without it (it still creates everything and just *prints* the `gh secret set` / `gh variable set`
> commands), then run those from your own laptop where `gh` is already logged in.

Run:

```bash
# Cloud Shell
gh auth login
```

`gh` will ask a few questions — accept the defaults:

1. **What account?** → **GitHub.com**
2. **Preferred protocol for Git operations?** → **HTTPS**
3. **Authenticate Git with your GitHub credentials?** → **Yes**
4. **How would you like to authenticate?** → **Login with a web browser**

> Only the **account (GitHub.com)** and the **browser** auth method matter for this guide — that's what lets the script call the GitHub API and lets you clone the repo next. The protocol and git-credential answers don't affect anything here, so just take the defaults and move on.

It then prints a **one-time code** in the form `XXXX-XXXX` and pauses. This is the *device-code flow* — exactly the right path for a browser terminal like Cloud Shell, which can't do a localhost redirect. Copy that code, then on **your own machine** open the URL it shows (**https://github.com/login/device**), paste the code, and approve the access. Back in Cloud Shell, `gh` detects the approval and finishes.

> [!WARNING]
> Don't close the Cloud Shell tab while it's waiting on the code — it's polling GitHub for your approval. Open the `github.com/login/device` page in a *separate* tab or on your phone, then come back. If the code expires, just re-run `gh auth login`.

**Success looks like:** `gh` prints something like `✓ Logged in as <your-github-username>`. You can re-confirm any time with:

```bash
# Cloud Shell
gh auth status
```

> Note: This is a **one-time** login on this single surface (Cloud Shell). You do **not** install or log into `gh` on the VM or anywhere else. If you ever skip this step, `deploy/gcp-setup.sh` still completes the Google Cloud side — it just prints the exact `gh secret set` / `gh variable set` commands at the end for you to run after logging in. So logging in now simply saves you that copy-paste later.

You now have: the right project selected (with Owner/Editor on it), its **Project ID** copied, billing confirmed, an authenticated Cloud Shell open, and `gh` logged in. That's the entire foundation — the next step is cloning the repo and running the one setup command.

Sources:
- [Locate the project ID — API Console Help](https://support.google.com/googleapi/answer/7014113?hl=en)
- [View and update projects — Google Cloud Documentation](https://docs.cloud.google.com/resource-manager/docs/view-update-projects)
- [gh auth login — GitHub CLI manual](https://cli.github.com/manual/gh_auth_login)

---

## Step 2 — Run the one-command setup

You did the hard part in Step 1 (opening Cloud Shell and logging into `gh`). This step is where it all pays off: one script stands up the entire GCP side and wires GitHub for you. Read it once so you know what it's doing, edit five lines, then run it.

### 2.1 Clone the repo and step into it — *Cloud Shell*

```bash
gh repo clone rivianpratama/Project-Maria && cd Project-Maria
```

Because you ran `gh auth login` in Step 1, `gh repo clone` uses that auth automatically — no password, no SSH-key setup. Cloud Shell already has `git`, `gh`, and `gcloud` preinstalled, so there's nothing else to install.

**What success looks like:** `gh` prints `Cloning into 'Project-Maria'...`, and your prompt now ends in `.../Project-Maria (main)`. Run `ls deploy/` and you should see at least `gcp-setup.sh`, `vm-bootstrap.sh`, `docker-compose.yml`, `Caddyfile`, and `env.vm.example` (there may be other files too). Those files need to be local so the script can copy them up to the VM.

> Note: If your Cloud Shell session timed out between steps, just re-run `gh auth login` and `cd Project-Maria` (the clone persists in your Cloud Shell home directory).

### 2.2 Edit the 5 values at the top of the setup script — *Cloud Shell*

Open the script in Cloud Shell's built-in editor (or `nano`):

```bash
nano deploy/gcp-setup.sh
```

Right at the top, under `# ===================== EDIT THESE =====================`, there are exactly five lines to set:

```bash
PROJECT_ID="YOUR_PROJECT_ID"        # the client's GCP project id
REGION="us-central1"                # keep a free-tier region (us-central1/us-east1/us-west1)
ZONE="us-central1-a"
GITHUB_REPO="rivianpratama/Project-Maria"
MACHINE="e2-micro"                  # free-tier eligible; use e2-small if the app gets RAM-tight
```

- **`PROJECT_ID`** — your Google Cloud **project ID**, not its display name. Find it on the console home page (top of the screen, under the project picker) or run `gcloud config get-value project`. It's lowercase with dashes, like `maria-prod-471203`. This is the one value you must get exactly right.
- **`REGION`** — this drives where your **Artifact Registry** (the image store) lives, and the VM pulls its image from the matching `<region>-docker.pkg.dev` host. Leave it `us-central1` unless you have a reason.
- **`ZONE`** — a specific datacenter inside that region, and the value that actually determines **free-tier eligibility**. Google's always-free e2-micro only counts when it runs in `us-west1`, `us-central1`, or `us-east1`, so keep `ZONE` inside one of those regions (zone `us-central1-a` lives in region `us-central1`). The script does **not** check this for you — if you pick a free `REGION` but a `ZONE` in a different region, you can quietly lose the free tier. Easiest safe rule: keep `REGION` and `ZONE` in the same free region.
- **`GITHUB_REPO`** — leave as `rivianpratama/Project-Maria` unless you forked it; this is the repo whose Actions secret/variables get wired.
- **`MACHINE`** — the VM size. **`e2-micro` is free-tier eligible** and is the right default — the bootstrap adds a 2 GB swapfile so it holds up. Only switch to `e2-small` (~$15/mo) if you later see out-of-memory kills in the logs. You can change this later, but resizing requires a brief **stop → `set-machine-type e2-small` → start** of the VM (a short downtime, not a live resize), so you don't have to decide perfectly now.

Save and exit (in `nano`: `Ctrl+O`, `Enter`, then `Ctrl+X`).

> [!WARNING]
> Don't quote-mangle these lines. Each value stays inside its double quotes (`PROJECT_ID="maria-prod-471203"`). A stray space or a smart-quote pasted from a doc will break the script with a confusing shell error.

### 2.3 Run it — *Cloud Shell*

```bash
bash deploy/gcp-setup.sh
```

The script runs top to bottom and narrates each phase with `>>` lines. In plain terms, here's everything it does:

1. **Sets your active project**, then **enables the four APIs** it needs: Compute Engine, Artifact Registry, IAP, and IAM. (First-time API enablement on a fresh project can take a minute — that's normal. There's no in-script retry on this step; if it fails, you re-run the whole script, which re-attempts it near the top.)
2. **Creates the Artifact Registry repo** (`project-maria`, Docker format) where your built images get stored.
3. **Creates two service accounts** — robot identities with no password:
   - `gh-deployer` — used by GitHub Actions to push images and to **manage Compute instances** (it gets the Compute Instance Admin role) and reach the VM over IAP. That role is broader than strictly needed — it can create/modify/delete any instance in the project — but it's the simple, least-config choice here.
   - `maria-vm` — the VM's own identity, used only to pull images (read-only).
4. **Grants the roles** each one needs: `gh-deployer` gets Artifact Registry writer, Compute Instance Admin, IAP tunnel access, OS Login, and permission to act as the VM's service account; `maria-vm` gets Artifact Registry **reader** only. (Least privilege for the VM — it can pull images but can't change anything.)
5. **Creates two firewall rules:** SSH (`tcp:22`) allowed **only from Google's IAP range** `35.235.240.0/20`, and web (`tcp:80,443`) open to the internet. So SSH is never exposed publicly; only the app is.
6. **Creates the VM** (`project-maria`, Debian 12, your chosen machine type, 30 GB disk) with the `maria-vm` service account attached.
7. **Bootstraps the VM over an IAP SSH tunnel.** First it copies `vm-bootstrap.sh` + `env.vm.example` up via `scp`; **that copy is the part that retries — up to 12 times, 15 s apart** — to give a freshly-created VM time to accept SSH (so a few `...VM SSH not ready yet` lines are expected, not an error). It then runs `bash /tmp/vm-bootstrap.sh` over SSH as a **single attempt** (the run itself is not retried), which installs Docker + Compose, adds the 2 GB swapfile, configures Artifact Registry auth, **scaffolds `/opt/maria/.env`** (auto-filling `IMAGE`, `SITE_ADDRESS`, `PUBLIC_BASE_URL`, `GOOGLE_OAUTH_REDIRECT_URI`, and a freshly generated `TOKEN_ENCRYPTION_KEY`), and installs a systemd unit so the stack restarts on reboot. **This step doubles as your proof that the IAP SSH tunnel works** — if it succeeds here, the GitHub Actions deploy will reach the VM the same way. (If the copy exhausts all 12 tries, the script doesn't stop there — it falls through to the `bash vm-bootstrap.sh` line, which then fails because the file isn't on the VM. In that case just re-run the whole script; see 2.5.)
8. **Creates the CI deploy key** for `gh-deployer` (a JSON key written to `/tmp/gh-deployer-key.json`).
9. **Wires GitHub for you** (because you ran `gh auth login`): sets the repo secret **`GCP_SA_KEY`** from that key, plus the variables **`GCP_PROJECT_ID`, `GCP_REGION`, `GCP_ZONE`, `GCP_VM_NAME`**, then deletes the local key file.

**What success looks like:** near the end you'll see a banner like:

```
============================================================
 VM ready.  External IP: <VM_IP>   HTTPS host: <VM_IP>.nip.io
============================================================

FINAL STEP — add your API keys to the VM, then deploy:
  gcloud compute ssh project-maria --zone us-central1-a --tunnel-through-iap --ssh-flag="-t" --command 'sudo nano /opt/maria/.env'
```

Write down that **`<VM_IP>`** and the **`<VM_IP>.nip.io`** host — you'll use them to verify HTTPS later.

> **Important — nothing is serving yet.** That green banner is success for Step 2, but no app is running: the image hasn't been deployed and your API keys aren't set. If you `curl https://<VM_IP>.nip.io/health` right now it will **not** respond — that's expected, not a failure. `/health` only goes green after you add keys (next step) and push to `main`.

If you *don't* see the GitHub-wiring lines and instead get a "gh isn't logged in here" message with manual `gh secret`/`gh variable` commands, that means `gh auth login` didn't take. In that case the deploy key is **left at `/tmp/gh-deployer-key.json`** — an unencrypted service-account credential sitting in your Cloud Shell. Run the printed `gh` commands promptly (the first one ends with `&& rm -f /tmp/gh-deployer-key.json`) so it doesn't linger, or just re-run `gh auth login` and re-run the script (it's safe to re-run; see 2.5).

### 2.4 GO / NO-GO: the one org-policy blocker

The only thing that can hard-stop this script is your organization disabling service-account **key** creation. If you see an error like:

```
FAILED_PRECONDITION: Key creation is not allowed on this service account.
```

at the **`>> Creating the CI deploy key...`** step, that's the org policy `constraints/iam.disableServiceAccountKeyCreation` being enforced. Everything before it (VM, firewall, bootstrap) already succeeded — only the GitHub auth key is blocked. Your options:

- Ask a GCP **org admin** to allow key creation for the `gh-deployer` service account (an exception on that constraint), then re-run the script, **or**
- Switch CI auth to **Workload Identity Federation** (keyless auth) — but note this *does* create a GitHub↔GCP trust binding. While the repo is still your personal one, prefer the admin exception above; save WIF for after the repo is the client's.

Good news: this path needs **no public `allUsers` IAM grant**, so this is the *only* policy blocker to worry about (one fewer than the Cloud Run path).

### 2.5 It's safe to re-run, and how to read an error

The script is **idempotent** — every "create" is guarded by a "describe … || create", so re-running it skips resources that already exist and only fills in what's missing. If any step fails (a typo'd `PROJECT_ID`, a not-yet-enabled API, a transient SSH timeout), fix the cause and just run `bash deploy/gcp-setup.sh` again.

A couple of things re-running does **not** do, so you're not surprised:

- **The API-enable step doesn't self-heal mid-run.** It's a single command near the top; re-running the whole script re-attempts it, but the running script will not retry it on its own.
- **Re-running does NOT overwrite an existing `/opt/maria/.env`.** The bootstrap only scaffolds it when the file is absent, so re-running **won't clobber the API keys you added** — good news. The flip side: it also **won't auto-fix a stale `IMAGE` or `SITE_ADDRESS`** in an already-created `.env`; if those are wrong, edit them by hand.

To read a failure: the script uses `set -euo pipefail`, so it **stops at the first command that fails** and the error is the last few lines of output. The `>>` line *immediately above* the error tells you which phase died (for example, `>> VM (e2-micro, Debian 12)...` followed by a red `ERROR:` means VM creation failed). Common first-run stumbles and fixes:

- *"PERMISSION_DENIED" / "billing"* — your account isn't Owner/Editor on the project, or billing isn't enabled. Fix that in the console (verify under **Billing** and **IAM & Admin → IAM**), then re-run.
- *API not enabled* — re-run the script; the enable step is near the top and runs again.
- *SSH/bootstrap timeout* — the VM may still be booting. Wait a minute and re-run; it'll skip the already-created VM and re-attempt the file copy and bootstrap from the top.

Once you see the `VM ready.` banner with your IP and the GitHub-wiring confirmation, the entire cloud side is built — but remember, **nothing is serving yet**. Next you'll add your API keys to `/opt/maria/.env` and push to deploy; only then will `/health` respond.

---

## Step 3 — Add your API keys

Your VM already has a `/opt/maria/.env` file waiting for you. When `gcp-setup.sh` bootstrapped the box, it copied the template from the repo and filled in everything it could figure out on its own: the container `IMAGE` to pull, the `SITE_ADDRESS` and public URLs (your `<VM_IP>.nip.io` host), and a freshly generated `TOKEN_ENCRYPTION_KEY`. So the plumbing is done — your only job in this step is to paste in a handful of API keys. Nothing else needs touching.

This is the **one and only** place those secrets live. The file sits on the VM owned by root at `chmod 600` (readable only by root), it is never committed to git, and it never leaves the box. That is exactly what you want for production secrets. Because it's root-owned and locked to `600`, **every command that reads or edits it is prefixed with `sudo`** — that's expected, not a sign anything is wrong. (A non-`sudo` attempt will fail with `Permission denied`.)

### 3.1 — Open the file over SSH (the VM)

You will edit the file directly on the VM. SSH is closed to the public internet, so you reach it through Google's IAP tunnel — the `--tunnel-through-iap` flag handles that for you. Run this from **Cloud Shell** (it's already authenticated):

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --ssh-flag="-t" --command 'sudo nano /opt/maria/.env'
```

Replace `<ZONE>` with the zone you set at the top of `gcp-setup.sh` (the default is `us-central1-a`).

**What success looks like:** the `nano` editor opens showing the file, and you can see lines like `IMAGE=...`, `SITE_ADDRESS=...`, and `TOKEN_ENCRYPTION_KEY=` already filled with a long random value. Note that `SITE_ADDRESS` will show your VM's **actual numeric IP**, e.g. `SITE_ADDRESS=34.27.1.2.nip.io` — not the literal text `<VM_IP>`. Seeing digits there is correct; it means the bootstrap worked and you're editing the right file.

> Note: The first time you SSH, `gcloud` may spend a few seconds generating an SSH key and propagating it — that's normal. If you see `Permission denied` or a tunnel error, double-check the `<ZONE>` is correct and that `gcp-setup.sh` finished cleanly (it bootstraps over this exact same tunnel, so if setup succeeded, this will too).

### 3.2 — Fill in the four required keys (the VM)

Scroll down in `nano` and set these four values. Three of them ship as bare lines — type the value right after the `=` with no spaces and no quotes:

```bash
ANTHROPIC_API_KEY=sk-ant-...
OPENROUTER_API_KEY=sk-or-...
LINQ_API_TOKEN=...
```

- **`ANTHROPIC_API_KEY`** and **`OPENROUTER_API_KEY`** power the two agents (the Convo and Ops models). Maria will not answer messages without them.
- **`LINQ_API_TOKEN`** comes from your **Linq Blue** dashboard — it's how Maria sends iMessages back out.

The fourth key, **`LINQ_AGENT_BOT_NUMBERS`**, is the bot's own phone number(s) in **E.164 format** (a `+`, country code, then the number — e.g. `+15551234567`), also from Linq Blue. This tells Maria which inbound messages are meant for her, so getting it right is what makes her respond at all.

> [!IMPORTANT]
> **This one line is different from the other three.** In the template it ships with a trailing comment:
> ```
> LINQ_AGENT_BOT_NUMBERS=          # REQUIRED: comma-separated E.164, e.g. +15551234567
> ```
> Do **not** just type after the `=` — that would leave the spaces and the `# REQUIRED...` text glued to your number, and Docker Compose reads this file literally, so the value would become the number *plus* spaces *plus* the comment, which Maria will never match. **Replace the whole line** so it reads exactly:
> ```
> LINQ_AGENT_BOT_NUMBERS=+15551234567
> ```
> with nothing after the number. If you run more than one bot number, separate them with commas and **no spaces**: `LINQ_AGENT_BOT_NUMBERS=+15551234567,+14155551234`.

Save and exit `nano`: press **Ctrl+O** then **Enter** to write the file, then **Ctrl+X** to close. You'll land back in Cloud Shell.

> [!WARNING]
> Do **not** add or change a `PORT` line. The template already ships `PORT=8080`, and Caddy reverse-proxies to that exact port — changing it breaks the connection between Caddy and the app. Leave it as-is.

> [!WARNING]
> Don't wrap values in quotes and don't add trailing spaces. Docker Compose reads this file literally, so `ANTHROPIC_API_KEY="sk-ant-..."` would pass the quotes through as part of the key and authentication would fail. Just `KEY=value`.

### 3.3 — Optional integrations (add later, same file)

These are blank by default and Maria runs fine without them — leave them empty for now and come back when you actually need the feature. They all live in this same `/opt/maria/.env`:

- **Supabase** (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) — persistent storage. Omit both to use the built-in in-memory dev fallback.
- **Gmail OAuth** (`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`) — email features. The redirect URI is already filled in for you.
- **DealMachine** (`DEALMACHINE_API_KEY`) — real-estate data lookups.
- **`OPENAI_API_KEY`** — only for legacy DALL·E / deepseek paths; you almost certainly don't need it.
- **`DEBUG_TOKEN`** — protects the `/debug` diagnostics dashboard if you choose to lock it down.

To add any of these later, re-run the same SSH command from step 3.1, edit, and save. One thing to know: **saving the `.env` does not make the change live on its own** — the running container only re-reads the file when Compose restarts it. If you've already deployed (Step 4), trigger a reload from Cloud Shell:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command 'cd /opt/maria && sudo docker compose up -d'
```

(Before your first deploy there's nothing running yet, so there's nothing to restart — your first push to `main` in Step 4 picks up the file.)

### A quick sanity check before you move on

Re-reading the file is a good habit to confirm your edits stuck. From **Cloud Shell**, this prints the four required lines but strips any trailing `#` comment first, so you're judging only the real value:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "sudo grep -E '^(ANTHROPIC_API_KEY|OPENROUTER_API_KEY|LINQ_API_TOKEN|LINQ_AGENT_BOT_NUMBERS)=' /opt/maria/.env | sed 's/#.*//'"
```

**What success looks like:** each of the four lines shows a non-empty value **to the right of the `=`** (after any trailing `#` comment is stripped). This matters most for `LINQ_AGENT_BOT_NUMBERS`: because its template line carries that `# REQUIRED...` comment, a *raw* grep would print the comment text and make a still-blank line look filled. The `sed 's/#.*//'` above removes the comment, so if `LINQ_AGENT_BOT_NUMBERS=` comes back with nothing after the `=`, you never actually set it — reopen the file (step 3.1) and replace the whole line as shown in 3.2. (The other three are bare lines, so they're judged correctly either way.)

That's it — your secrets are in place. You haven't deployed yet, so nothing is live; the keys just sit safely on the VM until your first push to `main` brings the stack up. On to Step 4.

---

## Step 4 — Deploy and verify

By now `gcp-setup.sh` has built your whole cloud footprint and bootstrapped the VM, and you've added your API keys to `/opt/maria/.env`. The last move is to tell GitHub Actions to build and ship the app. There are no new servers to touch here — every command below runs in a browser tab (Cloud Shell or github.com) or on your laptop. Let's get a green checkmark.

### 4.1 Trigger the first deploy

The deploy workflow (`.github/workflows/deploy.yml`) runs on **every push to `main`** *and* exposes a manual **Run workflow** button. Pick whichever path matches your situation.

**Option A — you have a commit to push** *(Cloud Shell or your local machine)*

If your clone has changes (whether you cloned in Cloud Shell, as Step 1 recommends, or on your laptop), just push from wherever the repo lives:

```bash
git push origin main
```

> [!WARNING]
> If the **only** change in your Cloud Shell clone is the `PROJECT_ID` you typed into
> `deploy/gcp-setup.sh`, do **not** commit/push it — that edit is just for running the script
> and shouldn't ship. Discard it first (`git checkout deploy/gcp-setup.sh`, or `git stash`), then
> use **Option B** or **Option C**. The workflow builds from the committed repo, so nothing in
> your edited clone needs to be pushed.

**Option B — everything is already committed** *(Cloud Shell or your local machine)*

If `git status` says **"nothing to commit, working tree clean,"** there's nothing for a normal push to send. Nudge the workflow with an empty commit:

```bash
git commit --allow-empty -m "Deploy Project Maria" && git push origin main
```

**Option C — no terminal handy, just click** *(github.com)*

The workflow declares `workflow_dispatch`, so you can launch it from the browser with zero git:

1. Open your repo on **github.com** → the **Actions** tab.
2. In the left sidebar, click the **Deploy to Compute Engine VM** workflow.
3. Click the **Run workflow** button (top right), leave the branch as **main**, and confirm with **Run workflow**.

> Note: The **Run workflow** button only appears once the workflow file exists on `main`. Since `deploy.yml` is already in the repo, you're set — but if you don't see the button, refresh the Actions page after your first push lands on `main`.

### 4.2 Watch the run *(github.com → Actions tab)*

Open the **Actions** tab and click into the running job (named **deploy**). You'll see it step through, in order:

1. **Authenticate to Google Cloud** — logs in using the `GCP_SA_KEY` secret (the `gh-deployer` key the setup script created).
2. **Set up gcloud** / **Configure Docker auth for Artifact Registry** — points the runner at your project and region.
3. **Build & push image** — runs `docker build`, then pushes **two tags**: `:$GITHUB_SHA` (the exact commit) and `:latest`. Keeping the per-commit tag is what makes rollbacks possible later. (To actually roll back, see **DEPLOY.md** — you set `IMAGE` to the older `:<commit-sha>` in `/opt/maria/.env` and re-run `up -d --wait`.)
4. **Ship compose files to the VM (IAP SSH)** — `scp`s `docker-compose.yml` + `Caddyfile` to the VM through the IAP tunnel (no public SSH port involved).
5. **Pull latest image + restart on the VM (IAP SSH)** — SSHes in and runs, **as root via `sudo`** on the VM, `sudo docker compose pull` then `sudo docker compose up -d --wait --wait-timeout 120`. As the final action of the same step it also runs `sudo docker image prune -f --filter "until=72h"` — that 72h window is what bounds how far back you can roll back. (If you ever run these by hand on the VM, keep the `sudo` — without it you'll hit permission errors.)

That last step is the important one. The `--wait` flag means Docker Compose will **block until the app container reports healthy** (its healthcheck calls `/health` internally). The job also guards itself first — it bails with a clear `FATAL:` message if Docker isn't installed or if `/opt/maria/.env` is missing — so a misconfigured VM fails fast instead of silently.

**What success looks like:** every step gets a green check, and the final step ends without printing an `App did not become healthy` block. Because the health gate is wired in, **green means the app is genuinely up and answering `/health` — not just "the container started."** That's the whole point of this pipeline: you can trust the checkmark.

> Note: The 120-second wait covers the container becoming healthy, and that's plenty in the normal case. But the healthcheck itself has a 25s start period and retries on a 30s interval, so on a **cold or RAM-tight e2-micro** the very first deploy can occasionally brush against the 120s ceiling and flip red even when the app is actually fine. If that happens, re-run the deploy once and check `sudo docker compose logs app` (see 4.4) before assuming a config problem — a slow first pull is not the same as a broken `.env`.

> [!WARNING]
> If the app never goes healthy within 120 seconds, the step prints `App did not become healthy:` followed by the **last 50 lines of the app's logs**, then fails the run red. Don't re-run blindly — read those logs first. The usual cause is a missing required key in `/opt/maria/.env` (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, or `LINQ_API_TOKEN`) or a bad `IMAGE` value. Fix `.env` on the VM (Step 3's `nano` command), then re-trigger.

### 4.3 Verify it's serving *(your local machine or Cloud Shell)*

Once the run is green, confirm the public HTTPS endpoint is live. Use the exact `<ip>.nip.io` host `gcp-setup.sh` printed at the end of Step 2 — the line starting **`HTTPS host:`** (also shown in the script's FINAL STEP block). That host is **your** VM's external IP, not the placeholder below — so swap in your own (the example `34.27.1.2.nip.io` is just an illustration):

```bash
curl https://<VM_IP>.nip.io/health
```

**What success looks like:** a JSON response like:

```json
{"status":"ok","timestamp":"2026-06-25T12:00:00.000Z","persona":{"convo":"...","ops":"..."}}
```

Seeing `"status":"ok"` over **HTTPS** means the full chain works end to end: Let's Encrypt issued a cert, Caddy is terminating TLS, and it's proxying through to the app on port 8080.

> Note: HTTPS may not answer for the **first minute or two** after a green deploy — Caddy is still obtaining its Let's Encrypt certificate for `SITE_ADDRESS`. If `curl` hangs or returns a TLS/cert error right after the run finishes, wait 60–120 seconds and try again. (`nip.io` shares Let's Encrypt rate limits; if issuance is throttled with a 429, give it a while or switch `SITE_ADDRESS` to a real domain.)

To watch the cert handshake in real time, you can tail Caddy's logs *(Cloud Shell or your local machine)*:

```bash
gcloud compute ssh project-maria --zone us-central1-a --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose logs -n 50 caddy"
```

> Note: Replace `us-central1-a` with the **ZONE** you set in `gcp-setup.sh` if you changed it. The VM is named `project-maria` (the script's default) — keep that name unless you edited `VM_NAME`.

### 4.4 If the run is red — read the logs

First, read the **failing step right in the Actions UI** — expand it on github.com and scroll to the error. Two common shapes:

- **Failed at an early step (auth / build / push):** usually a missing or mistyped repo secret/variable. Confirm on **github.com → your repo → Settings → Secrets and variables → Actions** (verify in the current GitHub UI) that the secret `GCP_SA_KEY` exists and the four variables `GCP_PROJECT_ID`, `GCP_REGION`, `GCP_ZONE`, `GCP_VM_NAME` are set. If any are **blank**, it's almost always because you hadn't run `gh auth login` *before* running `gcp-setup.sh` — the script only wires GitHub when `gh` is authenticated in that Cloud Shell. Two fixes: either run `gh auth login` and re-run `gcp-setup.sh` (it's idempotent), **or** run the five commands the script printed at the end (the `gh secret set GCP_SA_KEY …` line plus the four `gh variable set GCP_… …` lines). Re-running the script does *not* set them on its own if `gh` still isn't logged in.
- **Failed at "Pull latest image + restart" with `App did not become healthy`:** the app container started but couldn't pass `/health`. The job already dumped the app logs into the run output — read them there first. (Remember the timing caveat in 4.2: on a cold e2-micro the first deploy can time out even when the app is fine — if the logs look healthy, just re-run once.) For a deeper look, tail the live container logs *(Cloud Shell or your local machine)*:

```bash
gcloud compute ssh project-maria --zone us-central1-a --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose logs -n 100 app"
```

Once you've fixed the cause (almost always a value in `/opt/maria/.env`), re-trigger the deploy with any option from 4.1 — an empty commit or the **Run workflow** button is fastest. The workflow is safe to re-run, so iterate until you see green and `curl .../health` returns `"status":"ok"`. That's your deploy done.

---

## Step 5 — Point Linq at it (and optional domain/Gmail)

By now your stack is live at `https://<VM_IP>.nip.io` and `/health` returns OK. The last mile is telling Linq where to send incoming messages so Maria can actually reply. That is the one required step here — the domain and Gmail pieces below are genuinely optional, so do them only if you need them.

Throughout this section: `<VM_IP>` is the external IP `gcp-setup.sh` printed at the end of Step 2, and `<host>` is whatever public hostname you are using — either `<VM_IP>.nip.io` (the zero-cost default) or your real domain if you set one up below. And `<ZONE>` is the zone you set near the top of `deploy/gcp-setup.sh` (it defaults to `us-central1-a`, but if you changed it to e.g. `us-east1-b`, use that everywhere you see `<ZONE>` below — otherwise the `gcloud compute ssh` commands will fail with an "instance not found" error).

### Required: point the Linq Blue webhook at Maria

This is the live route that drives Maria, the Convo→Ops agent:

```
https://<host>/webhook
```

So with the default nip.io host it is, for example:

```
https://203.0.113.42.nip.io/webhook
```

You set this in the **Linq Blue dashboard** (not in GCP), on the webhook/integration settings for the phone number you listed in `LINQ_AGENT_BOT_NUMBERS`. Linq's exact menu wording changes over time, so look for the webhook URL field in your Linq Blue account settings rather than following a hard-coded click path — verify the current label in the Linq dashboard.

> [!WARNING]
> There is also a `POST /webhook/deepseek` route in the app. That is a **legacy persona** — do **not** point Linq at it. The live Maria agent is plain `/webhook`. (Confirmed in `src/index.ts`: `POST /webhook` is Maria/Convo→Ops; `POST /webhook/deepseek` is labeled "legacy persona".)

> Note: The number you register in Linq must also appear in `LINQ_AGENT_BOT_NUMBERS` in `/opt/maria/.env` (comma-separated E.164, e.g. `+15551234567`). If it does not, Maria will ignore the inbound messages even though the webhook is firing.

**What success looks like:** From a *different* phone, text the Linq number. Within a few seconds you get a reply back in the thread. To watch it happen server-side, tail the app logs from **Cloud Shell** (over the IAP tunnel):

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose logs -n 100 app"
```

You should see the inbound webhook arrive and Maria's outbound reply. If nothing arrives, double-check the URL ends in exactly `/webhook` (no trailing slash, `https` not `http`) and that `<host>` matches your live cert.

---

### Optional: use a real domain instead of nip.io

`nip.io` works great for testing, but for a client-facing production deployment a real domain (e.g. `app.yourdomain.com`) looks more professional and sidesteps the Let's Encrypt rate limits that the shared `nip.io` domain can hit. Caddy will auto-provision HTTPS for your domain exactly the way it did for nip.io — you just have to (1) point DNS at the VM and (2) tell the app its new hostname.

> **Why HTTPS just works:** `gcp-setup.sh` already opened ports 80 and 443 to the internet, so the moment your `A` record resolves to the VM, Caddy completes the Let's Encrypt HTTP-01 challenge on its own and issues the cert — there is nothing extra to open or configure. The one ordering rule: DNS must already resolve to the VM **before** you restart in step 3, since Caddy can only get the cert once the domain points at it.

**1) Point an `A` record at the VM — *your DNS provider* (e.g. Cloudflare, Namecheap, Google Domains).**

Create a single DNS record:

| Type | Name | Value |
|---|---|---|
| `A` | `app` (or `@` for the root) | `<VM_IP>` |

> [!WARNING]
> If your DNS provider has a proxy/CDN toggle (Cloudflare calls it the orange cloud), turn it **off** (set the record to "DNS only"). A proxy in front of port 80/443 will intercept the HTTP-01 challenge and Caddy will fail to get a certificate.

Confirm DNS has propagated before continuing — run this from **Cloud Shell** (or your local machine):

```bash
dig +short app.yourdomain.com
```

**Success:** it prints your `<VM_IP>`. (Propagation can take anywhere from a minute to an hour depending on your registrar's TTL.) Wait until this returns the right IP before doing the restart in step 3 — that is what lets Caddy get the cert on the first try.

**2) Update the three URLs in `/opt/maria/.env` — *Cloud Shell → the VM*.**

Open the env file over the IAP tunnel:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --ssh-flag="-t" --command 'sudo nano /opt/maria/.env'
```

Change these three lines from the `nip.io` values to your domain (note `SITE_ADDRESS` is the bare host with **no** scheme, while the other two are full `https://` URLs):

```bash
SITE_ADDRESS=app.yourdomain.com
PUBLIC_BASE_URL=https://app.yourdomain.com
GOOGLE_OAUTH_REDIRECT_URI=https://app.yourdomain.com/oauth/google/callback
```

Save and exit (`Ctrl+O`, `Enter`, `Ctrl+X` in nano).

**3) Restart the stack so Caddy picks up the new host — *Cloud Shell → the VM*.**

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose up -d --wait"
```

(The `--wait` flag means the command only returns once the app passes `/health` — so if the new config breaks something, you find out right here instead of later.)

**What success looks like:** within a minute or two Caddy obtains a fresh Let's Encrypt cert for the new host, and:

```bash
curl https://app.yourdomain.com/health
```

returns OK with a valid (browser-trusted) certificate. If you see a cert error at first, give Caddy a moment and check its logs:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose logs -n 50 caddy"
```

> Note: Once the domain is live, go back and update the **Linq webhook** to `https://app.yourdomain.com/webhook`. The nip.io host keeps working as long as the IP is unchanged, but you want Linq pointed at the hostname you'll keep.

---

### Optional: enable Gmail (Google OAuth)

Skip this unless you want Maria to read/send email on a Gmail account. It requires creating an OAuth 2.0 Client ID in the **Google Cloud Console** and filling two more values in `.env`.

**1) Configure the OAuth consent screen first — *Google Cloud Console (browser).***

In the console (project `YOUR_PROJECT_ID`), open **APIs & Services → OAuth consent screen** and complete it (User type "External" is fine for a single account; add your Google account as a Test user while in testing mode). You must do this before you can create a client ID — verify the exact wording in the current console, as Google occasionally reorganizes this screen.

**2) Create the OAuth Client ID — *Google Cloud Console (browser).***

Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**, choose **Web application**, and under **Authorized redirect URIs** add your callback URL (more on getting the exact string right in step 3):

```
https://<host>/oauth/google/callback
```

(Use your real domain here if you set one up above.) This matches the `GET /oauth/google/callback` route in the app and the `GOOGLE_OAUTH_REDIRECT_URI` already scaffolded in `/opt/maria/.env`. Click **Create** and copy the **Client ID** and **Client secret** that pop up.

> [!WARNING]
> The redirect URI must match **byte-for-byte** between the console and `GOOGLE_OAUTH_REDIRECT_URI` in `.env` — same scheme (`https`), same host, same `/oauth/google/callback` path, no trailing slash. A mismatch is the #1 cause of `redirect_uri_mismatch` errors at sign-in.

**3) Put the credentials in `.env` and restart — *Cloud Shell → the VM*.**

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --ssh-flag="-t" --command 'sudo nano /opt/maria/.env'
```

The bootstrap wrote `GOOGLE_OAUTH_REDIRECT_URI` with the **nip.io** value, and it only became your domain if you edited it in the domain step above. So don't reconstruct the URL from memory — read the actual `GOOGLE_OAUTH_REDIRECT_URI` line in this file and register **that exact string** in the console (step 2). That guarantees the two sides match byte-for-byte whether you're on nip.io or a domain. Then set these two:

```bash
GOOGLE_OAUTH_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=...
```

Save, then restart the stack:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose up -d --wait"
```

(As above, `--wait` holds the command until the app reports healthy on `/health`.)

**What success looks like:** the app comes back healthy (`curl https://<host>/health` is OK), and visiting the Gmail connect flow lets you complete Google sign-in and land back on `/oauth/google/callback` without a `redirect_uri_mismatch`. Refresh tokens are encrypted at rest with the `TOKEN_ENCRYPTION_KEY` the bootstrap already generated for you — nothing more to set there.

> Note: While your consent screen is in "testing" mode, only accounts you added as **Test users** can authorize. That's expected for an internal/single-account setup; you don't need to publish the app.

---

## Everyday use, troubleshooting & handing off

By now the hard part is behind you. Day-to-day, you mostly just `git push` and let GitHub Actions do the rest. This section covers the everyday loop, how to look under the hood when something's off, and how to cleanly hand the whole thing to the client at the end.

### The everyday loop: just push

Once setup is done, shipping a change is one command.

**On your local machine** (or in Cloud Shell):

```bash
git push origin main
```

That's it. The push triggers `.github/workflows/deploy.yml`, which builds the image, pushes it to Artifact Registry (tagged with both `latest` and the commit SHA), ships `docker-compose.yml` + `Caddyfile` to the VM over the IAP SSH tunnel, then on the VM runs `sudo docker compose pull && sudo docker compose up -d --wait --wait-timeout 120`.

**What success looks like:** a green check on the **Actions** tab at `github.com/rivianpratama/Project-Maria/actions`. That final `up -d --wait --wait-timeout 120` is the key bit: it waits up to 120 seconds for the container to come up *and* pass `/health`, and if it times out the job prints the last 50 app log lines (`docker compose logs --tail=50 app`) and fails red. So a green run means the new code is genuinely live, not just "pushed." A quick confirmation from anywhere:

```bash
curl https://<VM_IP>.nip.io/health
```

> Note: No code change to ship but you want to force a redeploy? Use an empty commit (`git commit --allow-empty -m "Deploy" && git push`) or click **Run workflow** on the Actions tab — the workflow has `workflow_dispatch` enabled.

### Reading the logs

When you want to see what the app is doing, tail its container logs over the IAP tunnel.

**From Cloud Shell** (or local, if you have `gcloud` set up):

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose logs -f app"
```

Replace `<ZONE>` with the zone you set in `gcp-setup.sh` (e.g. `us-central1-a`). The `-f` follows live; press `Ctrl-C` to stop. To grab a recent snapshot instead of following, swap `-f` for `-n 100`. To inspect Caddy (TLS/cert issues), use `logs caddy` instead of `logs app`.

**What success looks like:** a stream of the app's startup and request logs. If the SSH step itself hangs, that's almost always the tunnel — see the troubleshooting table below.

> Note: `<ZONE>` is the same value you can see on the repo's Actions variables (`GCP_ZONE`), and the VM name is always `project-maria`.

### Rolling back to a previous version

Every deploy pushes a `:<commit-sha>` tag, and those tags live in Artifact Registry **indefinitely** — `gcp-setup.sh` configures no cleanup policy on the repo, so any past commit's image is always there to roll back to (the VM just re-pulls it). To roll back, you point the VM's `IMAGE` at the older tag and restart.

> Note: You may have seen `72h` mentioned around images. That comes from the `docker image prune -f --filter "until=72h"` the deploy runs **on the VM** to keep the local disk tidy. It only clears the VM's *local* image cache — it has nothing to do with how long tags are kept in Artifact Registry, and it never blocks a rollback (an evicted image is simply re-pulled).

**On the VM** (edit the env file):

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --ssh-flag="-t" --command "sudo nano /opt/maria/.env"
```

Change the `IMAGE` line to pin the known-good SHA (find it on the Actions run, or in `git log`):

```
IMAGE=<REGION>-docker.pkg.dev/YOUR_PROJECT_ID/project-maria/project-maria:<previous-commit-sha>
```

Save (`Ctrl-O`, `Enter`, `Ctrl-X`), then bring the stack up on that image:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "cd /opt/maria && sudo docker compose pull && sudo docker compose up -d --wait"
```

**What success looks like:** `up -d --wait` returns 0 and `curl https://<VM_IP>.nip.io/health` is healthy on the old image.

> [!WARNING]
> **A pinned rollback STICKS — future pushes won't go live until you unpin it.** This trips people up, so read carefully. The deploy ships only `docker-compose.yml` + `Caddyfile` to the VM; it **never** touches `/opt/maria/.env`. Compose runs `image: ${IMAGE}`, which is read from that `.env`. So once you pin `IMAGE=...:<sha>`, every later `git push` will still build and push a fresh `:latest` to the registry, but `docker compose up` on the VM keeps running the **pinned SHA** — your new code silently does *not* deploy, and `/health` will look green the whole time. After you've shipped the real fix (fix the bug in code, or `git revert` the bad commit), you **must** edit `/opt/maria/.env` back to `IMAGE=...:latest` and re-run `sudo docker compose pull && sudo docker compose up -d --wait` on the VM, or future deploys will keep having no effect.

### Recovering after a reboot

You normally don't have to do anything. The bootstrap installed a systemd unit named **`maria`** (`/etc/systemd/system/maria.service`) that runs `docker compose up -d` from `/opt/maria` on boot, so the stack comes back by itself after a VM restart or a maintenance reboot.

If it ever doesn't, start it by hand **on the VM**:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "sudo systemctl start maria"
```

To check its state or see why it didn't start:

```bash
gcloud compute ssh project-maria --zone <ZONE> --tunnel-through-iap \
  --command "sudo systemctl status maria"
```

**What success looks like:** `systemctl status maria` shows `active (exited)` (it's a `oneshot` unit that hands off to Docker), the containers are up, and `/health` answers.

### Resizing the VM (e2-micro → e2-small)

If the logs show OOM-kills or the app feels starved, bump the machine type. Compute Engine requires the instance to be stopped to change its type, so this is a stop → resize → start.

**From Cloud Shell:**

```bash
gcloud compute instances stop project-maria --zone <ZONE>
gcloud compute instances set-machine-type project-maria --zone <ZONE> --machine-type e2-small
gcloud compute instances start project-maria --zone <ZONE>
```

**What success looks like:** the instance starts on `e2-small`, the `maria` unit brings the stack back, and `/health` is green within a minute or two. Confirm the type with:

```bash
gcloud compute instances describe project-maria --zone <ZONE> --format="get(machineType)"
```

> [!WARNING]
> Two things to expect on resize. **(1)** e2-small (~$15/mo) is **not** free-tier — your bill goes up. **(2)** The VM was created with an **ephemeral** external IP (`gcp-setup.sh` reserves no static address). Stopping the VM — which a machine-type change requires — can **release that IP**, and the VM may come back with a *different* address. That would break `<VM_IP>.nip.io` and your Linq webhook URL. So after the resize, re-check the IP:
> ```bash
> gcloud compute instances describe project-maria --zone <ZONE> \
>   --format="get(networkInterfaces[0].accessConfigs[0].natIP)"
> ```
> If it changed, update `SITE_ADDRESS`, `PUBLIC_BASE_URL`, and `GOOGLE_OAUTH_REDIRECT_URI` in `/opt/maria/.env` (then re-run `sudo docker compose up -d --wait`), and update the webhook URL in Linq. If you need the address to survive stops, reserve a static IP for the instance *before* you stop it. The app is also briefly down during the stop/start — a minute or two.

### Troubleshooting

| Symptom | Cause → Fix |
|---|---|
| CI fails at the **Authenticate to Google Cloud** step | This is the `google-github-actions/auth@v2` step — it fails when the repo secret `GCP_SA_KEY` is missing or invalid. Check Settings → Secrets and variables → Actions (*verify in the current console*). Re-running `gcp-setup.sh` with `gh` logged in regenerates and re-sets it. |
| CI fails at an **IAP SSH** step (scp / ssh to the VM) | This is a different cause from the auth step. Usually the variables `GCP_ZONE` / `GCP_VM_NAME` (or `GCP_PROJECT_ID` / `GCP_REGION`) are missing, or the `gh-deployer` SA lacks IAP/compute access. The VM was already bootstrapped over IAP during setup, so the tunnel itself is known-good. `gcp-setup.sh` sets all 4 variables and grants the deployer `roles/iap.tunnelResourceAccessor` + `roles/compute.instanceAdmin.v1` — re-run it with `gh` logged in to re-wire everything. |
| Deploy fails: **"App did not become healthy"** | The container started but didn't pass `/health` within 120s. The job prints the last 50 app log lines — read them. Almost always a missing required key in `/opt/maria/.env` (`ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `LINQ_API_TOKEN`, `LINQ_AGENT_BOT_NUMBERS`) or a bad `IMAGE` tag. Fix the env on the VM, then re-run the workflow. |
| `curl https://<VM_IP>.nip.io/health` hangs or shows a bad/invalid cert | Caddy is still fetching its Let's Encrypt cert (give it 1–2 min), or `nip.io` hit a Let's Encrypt **rate limit (429)** since the domain is shared. Check `sudo docker compose logs caddy`. If rate-limited, wait, or point a real domain at `<VM_IP>` and set it as `SITE_ADDRESS`. |
| `denied: permission` on image pull (on the VM) | The VM's Artifact Registry docker auth expired. Re-run it **on the VM**: `sudo gcloud auth configure-docker <REGION>-docker.pkg.dev --quiet`, then retry the deploy. |
| App didn't come back after a reboot | Start the boot unit: `sudo systemctl start maria` (it's enabled, so this also runs on boot). Check `sudo systemctl status maria` and `sudo docker compose logs app` if it still won't come up. |
| SSH command itself hangs / "permission denied" over IAP | Confirm you're using `--tunnel-through-iap` (port 22 is closed to the public internet — only `35.235.240.0/20` is allowed). Make sure your Cloud Shell identity has IAP tunnel access on the project. |

### Handing the repo to the client

When the project ends, the goal is to leave the client fully self-sufficient and to cut your own access. Do these in order.

**1. Scrub `.env` from git history and rotate keys** — *your local machine.* The `.env` was committed earlier in history, so removing the current file isn't enough.

`git-filter-repo` is the right tool, but it has two sharp edges a casual 3-liner hides: by default it **refuses to run on a working clone** (it aborts with "Refusing to destructively overwrite repo history" unless the repo is freshly cloned, or you pass `--force`), and after it rewrites history it **removes the `origin` remote**. So the safe sequence is:

```bash
# Work in a FRESH clone so filter-repo will run without complaint:
git clone https://github.com/rivianpratama/Project-Maria scrub && cd scrub

# Purge .env from all history (install git-filter-repo first if needed):
git filter-repo --path .env --invert-paths

# filter-repo dropped the remote — add it back, then force-push the rewritten history:
git remote add origin https://github.com/rivianpratama/Project-Maria
git push --force origin main
```

(If you must do this in your existing working clone instead, add `--force` to the `filter-repo` command — same remote-removal and force-push caveats apply.)

> [!WARNING]
> History scrubbing reduces exposure but **rotation is what actually protects the client.** Treat **every** key that ever lived in `.env` as compromised and rotate it — `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `LINQ_API_TOKEN`, and any optional `SUPABASE_*`, `GOOGLE_OAUTH_*`, `DEALMACHINE_API_KEY`, `OPENAI_API_KEY`. A force-push rewrites history, so coordinate it before anyone else has the repo cloned (others must re-clone afterward).

**2. Transfer the repo and re-wire CI** — *github.com + Cloud Shell.* Transfer the GitHub repo to the client's org (Settings → General → Danger Zone → Transfer ownership — *verify in the current console*). Then re-create the CI secret + variables for the new repo. The clean way is to re-run setup from a fresh clone with the client's `gh` logged in:

```bash
gh auth login
gh repo clone <client-org>/Project-Maria && cd Project-Maria
nano deploy/gcp-setup.sh      # set their PROJECT_ID / REGION / ZONE / GITHUB_REPO / MACHINE
bash deploy/gcp-setup.sh      # idempotent — re-wires GCP_SA_KEY + GCP_* variables
```

(Or set them by hand with `gh secret set GCP_SA_KEY ...` and `gh variable set GCP_PROJECT_ID ...` etc. — `gcp-setup.sh` prints the exact commands if `gh` isn't logged in.)

**3. Rotate the deploy key** — *Cloud Shell.* The old `gh-deployer` key (the one in `GCP_SA_KEY`) was generated under your access. Create a fresh one, set it as the new secret, and delete the old key so your interim credential no longer works:

```bash
gcloud iam service-accounts keys create /tmp/gh-deployer-key.json \
  --iam-account gh-deployer@YOUR_PROJECT_ID.iam.gserviceaccount.com
gh secret set GCP_SA_KEY --repo <client-org>/Project-Maria < /tmp/gh-deployer-key.json
rm -f /tmp/gh-deployer-key.json
# then list keys and delete the old one by id:
gcloud iam service-accounts keys list \
  --iam-account gh-deployer@YOUR_PROJECT_ID.iam.gserviceaccount.com
gcloud iam service-accounts keys delete <OLD_KEY_ID> \
  --iam-account gh-deployer@YOUR_PROJECT_ID.iam.gserviceaccount.com
```

**What success looks like:** a deploy still goes green with the new key, and the old key id no longer appears in `keys list`.

> Note: **Optional but recommended** — now that the repo and the GCP project are both the client's, switch CI auth from the SA key to **Workload Identity Federation**. That removes the long-lived `GCP_SA_KEY` secret entirely (GitHub mints short-lived tokens instead) and sidesteps the `iam.disableServiceAccountKeyCreation` org-policy blocker for good. It's more setup, so treat it as a hardening follow-up rather than a launch requirement.

### Security recap

The design keeps the attack surface small — keep it that way after handoff:

- **SSH is never exposed to the internet.** Port 22 is reachable only through Google's IAP tunnel (firewall allows `tcp:22` from `35.235.240.0/20` only); only `80`/`443` are public. Always connect with `--tunnel-through-iap`.
- **All secrets live in one file, `/opt/maria/.env`, at `chmod 600`**, only on the VM, never committed. The bootstrap sets these permissions for you; don't loosen them.
- **The app container runs as a non-root user *and* has a memory cap — two distinct protections.** It runs as `USER node` (set in the `Dockerfile`), which limits the damage an attacker can do *inside* a compromised container. Separately, `docker-compose.yml` sets `mem_limit: 768m` on the app (and `128m` on caddy); *that* memory cap is what stops a runaway or leaky container from OOM-killing the whole 1 GB e2-micro. Don't conflate the two — non-root is escape mitigation, the memory cap is blast-radius containment.
- **The VM pulls images with its own least-privilege identity** — the `maria-vm` service account has only `artifactregistry.reader`. The push side (`gh-deployer`) is the only writer, and after handoff its key is the client's.

