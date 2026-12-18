# Donetick

Donetick is a local-first household recurring chores, fair family rotation, and home maintenance scheduler adapted for Nimi Desktop. It pairs Donetick's React workspace with an embedded single-binary pure-Go and SQLite engine running privately inside your Nimi profile.

## What You Can Do

- **Manage recurring chores and home maintenance locally**: Schedule daily, weekly, monthly, interval, adaptive, or completion-based tasks with subtasks, points, labels, projects, filters, and household Things.
- **Keep household rotation fair**: Assign chores across household members using round-robin, least-completed, least-assigned, or random rotation policies and track completion history and points.
- **Draft chores in plain language with AI**: Open the **AI Chore Planner** from the sidebar to enter requests like `Replace water filter every 90 days, rotate fairly between household members, high priority`, review the structured recurrence, rotation, priority, and due date preview, and add it directly into your local Donetick database.
- **Generate weekly household plans and fairness summaries**: Switch the planner to **Weekly Plan & Fairness** to summarize overdue items, upcoming 7-day chores, and workload balance across your live household data.

## First Steps

1. Launch **Donetick** from Nimi Home. Your local SQLite household workspace (`My Home`), default labels, and starter recurring chores are provisioned automatically with no external server or login wall.
2. Check off chores on the Home dashboard, browse the full list under **All Tasks**, or manage household members, labels, and projects from the sidebar.
3. Click **AI Chore Planner** in the sidebar whenever you want to draft a recurring task in plain language or review your weekly rotation balance. On first use, Nimi will guide you on demand to connect or choose a model for the **AI Chore & Maintenance Planner** (`planner`) slot.

## AI Model Slots

- **`planner` (`text.generate`, required for AI features)**: Converts natural-language chore and maintenance descriptions into structured Donetick task drafts and produces grounded weekly household plans and fairness summaries. All manual chore management works without configuring an AI model.

## Data Storage & Privacy

- All chores, recurring schedules, completion history, rotation state, labels, projects, and attachments are stored locally inside your Nimi-managed Electron profile directory (`donetick-data/donetick.db` and `donetick-data/storage/`).
- The embedded Go backend binds exclusively to an ephemeral loopback port (`127.0.0.1`) authenticated by a per-launch 256-bit host key between Electron and the local service.
- Upstream analytics, Plausible scripts, Service Worker registration, external push relays, and external OAuth redirects are disabled in desktop mode. Only prompts and live chore summaries you explicitly submit to the planner are sent to the model you configure in Nimi.

## Limitations

- Local desktop profile mode initializes a single private household workspace automatically; remote multi-device sync, push relays, and external cloud billing are disabled in the desktop package.
- AI-generated schedules, priorities, and rotation suggestions are drafts for your review before saving to your local database.

## Help & Source

- Project repository: https://github.com/nimiplatform/donetick
- Issue tracker: https://github.com/nimiplatform/donetick/issues
- Upstream backend: https://github.com/donetick/donetick
- Upstream frontend: https://github.com/donetick/frontend
