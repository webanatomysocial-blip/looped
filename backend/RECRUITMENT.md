# Recruitment module: deploy notes

## Private file storage (required)
Resumes and interview recordings are stored outside the public `/uploads` folder, in
`RECRUITMENT_STORAGE_DIR` (default: `backend/private/recruitment`). They are never served
statically; only admins and managers can open them, through signed links that expire after 10 minutes.

In Docker, files inside the container are lost on rebuild. Mount a server folder:

```yaml
# docker compose, under the loooped_app service
    environment:
      - RECRUITMENT_STORAGE_DIR=/app/private/recruitment
    volumes:
      - /opt/apps/loooped/private:/app/private
```

Create it once on the server: `sudo mkdir -p /opt/apps/loooped/private && sudo chmod 700 /opt/apps/loooped/private`
(the user the container runs as must be able to write to it). Back this folder up together with the database.

Size: about 5 MB per minute of interview (≈25–50 MB per interview). Recordings are deleted after the
retention period set in Recruitment → Settings (default 180 days).

## Settings (environment)
- `PUBLIC_APP_URL`: the site address used in candidate emails (default `https://looped.in`).
- `RECRUITMENT_EMAILS=off`: turns candidate emails off. Emails also need the existing `GMAIL_USER`.
  Candidates are emailed only for good news: interview invitation, final interview schedule / changes, selection.
  Rejections appear only on their tracking page.

## Pages
- Public: `/careers` (jobs), `/careers/:id` (apply), `/careers/track/:token` (status), `/careers/interview/:token`.
- Internal: `/recruitment` (every admin and manager).

## Database
New tables, created at startup: `rec_jobs`, `rec_applications`, `rec_history`, `rec_questions`, `rec_settings`,
`rec_interviews`, `rec_interview_questions`, `rec_events`, `rec_evaluations`, `rec_schedules`. Departments reuse
`employee_categories`. No existing table is changed.

## AI interview evaluation (off by default)

When a transcript of a submitted interview is finished, a background worker can ask an AI provider to analyse it: each
answer (accuracy, quality, correct, incorrect and missing concepts, transcript lines with times, follow-up questions), five
scores out of 10 with reasons, strengths, knowledge gaps, improvement areas, evidence quality and how far the assessment can
be relied on. Answers are judged against the job post and its experience level. A score is empty when the evidence is not enough. It is an aid for reviewers:
it never changes an application.

**What is sent:** the job post (title, description, responsibilities, qualifications, skills, experience), the questions, the transcript of the answers, the expected concepts and the rubric. Not sent: recordings,
resume, application details, times. The candidate's own name, emails and phone-like numbers are taken out of the
text first; a name the transcript misspells, or somebody else's name, can still get through.

**Three locks:** `INTERVIEW_AI=on` on the server, an admin-approved AI notice in use, and the candidate must have ticked the optional AI evaluation box
on a consent notice that names the provider. The notices are in `src/services/interviewConsent.ts`; v1 (in use) does not mention AI, v2 does. An admin
approves v2 in Recruitment → Settings. Interviews under v1, or where the candidate declined, are never sent;
the interview and human review go ahead as usual. v2 also asks separately before resume text
is used to write questions; under v1 the resume is never sent and everyone gets the question bank. Resume questions have their own switch below. To change a published text, add a version.

| Setting | Meaning |
|---|---|
| `INTERVIEW_AI=on` | Switches it on. Anything else: nothing is queued or sent |
| `RESUME_AI_QUESTIONS=on` | Interview questions written from the resume, using the assistant's AI provider and key. Off by default: anything else means no resume text is sent and everyone gets the question bank. Also needs an approved notice and the candidate's yes to resume use. Independent of `INTERVIEW_AI` |
| `INTERVIEW_AI_CONSENT=off` | **Internal testing only.** Skips AI consent and notice approval for evaluation, never for resume questions. On a server with real candidates their answers would be sent without their agreement. Remove it before real use |
| `INTERVIEW_AI_MODEL` | Required. Model name at the provider |
| `INTERVIEW_AI_PROVIDER` | Default `openai`. Another provider also needs a consent notice that names it |
| `INTERVIEW_AI_API_KEY` | Required. A key used only for this; the assistant's key and `OPENAI_API_KEY` are never used |
| `INTERVIEW_AI_TIMEOUT_MS` | Per call, default 180000 |

- Transcripts finished in the last 24 hours are evaluated by themselves; for older ones an admin sends `POST /api/recruitment/interviews/:id/ai-evaluation`.
- `GET` on the same address shows the status and result (admins and managers).
- Rubrics: `GET /api/recruitment/ai-rubrics`, `PUT /api/recruitment/ai-rubrics/default` or `/:roleId` (admins). Each save is a new version.
- Tables, made at startup: `rec_ai_evaluations`, `rec_ai_rubrics`. Evaluations are deleted together with the recording.

### Testing with one interview

`node dist/scripts/testInterviewAI.js <interview id> --confirm-internal-test` (on the live app also `--allow-live`)

Sends exactly one interview to the AI provider and checks what was saved. Needs `INTERVIEW_AI_API_KEY` and `INTERVIEW_AI_MODEL`.
It works while `INTERVIEW_AI` is off, never starts the worker, and refuses an unfinished transcript, a missing AI
consent, a missing notice approval, and `INTERVIEW_AI_CONSENT=off`. It cannot tell a team member from a candidate: the flag is
your confirmation.

### Comparing models

`node dist/scripts/benchmarkInterviewAI.js` with `list`, `export <5 to 10 interview numbers>`, `check` or `run`. It works while
`INTERVIEW_AI` is off. People score every interview in `cases.json` first, without seeing AI scores. `run` sends the same
interviews to each model (default `gpt-5.4-nano` and `gpt-5.4-mini`, twice each) and writes a report. An interview accepted
under v1 is refused until `permission` says how and when that candidate agreed.
Files are in `ai-benchmark/` in the recruitment storage folder. They hold interview text and are **not** removed by
retention or when a candidate's data is deleted: delete the folder after choosing a model.
