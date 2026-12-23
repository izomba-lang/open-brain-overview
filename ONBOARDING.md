# Open Brain — Quick Start

A personal AI memory system built on Supabase + pgvector. You send thoughts in via Telegram or an AI client, the system stores and links them, and answers questions against your own knowledge base.

## What you get

- **Telegram bot** — text or voice -> a thought with auto-categorization; `/today`, `/tasks` commands
- **MCP server** — 28 tools for Claude Desktop, Cursor, Claude Code
- **Skills system** — meeting-brief, follow-up, weekly-report, and 12 more ready-made recipes

## Architecture

```
Telegram / AI client
      |
Supabase Edge Functions (Deno)
      |
PostgreSQL + pgvector
      |
OpenRouter API (embeddings + LLM)
```

## Setup: 8 steps

Detailed guide: https://github.com/izomba-lang/open-brain-overview/blob/main/SETUP-GUIDE.md

Short version:

1. **Supabase** — create a project at supabase.com
2. **Database** — run the SQL from the guide, then the migrations from `src/supabase/migrations/`
3. **API keys** — OpenRouter, Telegram Bot Token, Telegram User ID, Groq (for voice), and make up an MCP_ACCESS_KEY
4. **Supabase CLI** — `brew install supabase/tap/supabase && supabase login`
5. **Clone the repo** — `git clone https://github.com/izomba-lang/open-brain-overview.git`
6. **Deploy** — copy `topic_config.example.ts` and `persona_config.example.ts` to the same names without `.example` (deploy fails without them), then `supabase link`, `supabase secrets set ...`, `supabase db push`, `supabase functions deploy`
7. **Telegram webhook** — `curl -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" ...`
8. **AI client** — connect the MCP server to Claude Desktop / Cursor / Claude Code

## Cost

- Supabase Free tier (500MB database, 500K invocations/month)
- OpenRouter ~$0.001/embedding, ~$0.005/metadata extraction
- Groq Free tier
- Telegram is free

In practice, < $1/month at 50–100 thoughts/day.

## Skills (15)

Exported to [`skills/library/`](skills/library/), see the README there for how to import them.

**Communication:** text-quality-pipeline, draft-email, email-writer, follow-up, ru-deck-editor

**Management:** meeting-brief, weekly-report, delegate-task, decision-log, product-manager, plan-ceo-review, executive-summary-generator, weekly-engineering-retrospective

**Development:** code-reviewer, office-hours

You can create your own via `manage_skill` or import from GitHub via `import_skill`.

## Brain-wiki (nightly compilation)

An optional layer on top of the thought database. Every night the Wiki Compiler:

1. Finds entities (countries, people, companies, topics) with new thoughts
2. Gathers all thoughts for an entity and sends them to Claude Sonnet
3. Claude generates a markdown page: TL;DR, open questions, key decisions, contradictions
4. The page is committed to a private `brain-wiki` GitHub repo

Open Obsidian in the morning (with the Obsidian Git plugin) to a fresh wiki with cross-links and a Graph View:
- `countries/germany.md` — everything about a specific market
- `people/ivanov.md` — interaction history with a contact
- `topics/tax-planning.md` — a topic summary
- `_contradictions.md` — where the data conflicts with itself

MCP tools for the wiki: `compile_wiki`, `manage_wiki_entity`, `manage_artifact`

Cost: ~$0.15 per page, ~$3 for a full run over 20 entities, ~$0.50/night incremental.

## MCP tools (28)

- Thoughts: search_thoughts, list_thoughts, thought_stats, capture_thought, update_thought, delete_thought, get_transcript
- People: manage_person, list_people, delete_person, merge_person, manage_alias
- Projects: manage_project, list_projects, delete_project, review_context
- Skills: route_task, list_skills, manage_skill, import_skill
- Wiki: compile_wiki, manage_wiki_entity, manage_artifact
- Health: get_health_summary, get_health_trend, correlate_health_thoughts
- Other: get_style_profile, voice_call

The migrations cover everything except health: `health_metrics_daily` and `health_workouts` are not published, so the three health tools return an error. `voice_call` also needs the Vapi functions described in [MODULES.md](MODULES.md).

## Going further

- [MODULES.md](MODULES.md) — every module beyond the core (Gmail/Calendar, wiki, proactive advisor, meeting recording with speaker ID, voice calls), in setup order, with costs
- [LESSONS.md](LESSONS.md) — what broke in production and the rules that came out of it. Before deploying, check that the model in `TASK_MODEL` still exists on OpenRouter (section 3)

## Useful commands once set up

- Via Telegram: just send text (it's saved as a thought), start with `?` to ask a question
- Via an AI client: "What do I know about X?", "Prepare a brief for the meeting", "Draft a follow-up"
- Wiki: "Add Argentina to the wiki", "Attach the financial model to the Germany page"
