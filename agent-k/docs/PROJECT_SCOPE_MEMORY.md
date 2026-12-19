# Agent K project-scope memory

This file is intentionally explicit so a new coding session does not infer a
production deployment project from the presence of security and deployment
documentation.

## Absolute goal

Create Agent K and make it work. The project is a school capstone currently in
local development.

## iReport incident and reporting scope

iReport is for actual, immediate emergency incidents. MDRRMO monthly and
quarterly reporting can reuse the emergency response records, but matching an
agency tally workbook does not expand resident intake into routine patient
transport, scheduled dialysis trips, or other non-emergency office services.
Keep detailed tally fields in responder/Admin documentation after response,
rather than adding them as prerequisites for residents to request help.

## What to prioritize

- Implement the Agent K coordinator, workers, and app integrations.
- Run realistic local experiments with Mimo and Gemini when requested.
- Simulate or exercise resident messages, reports, corrections, and Admin
  reflection.
- Prefer the smallest direct implementation that answers the current question.
- Report actual observed behavior and gaps so they can be fixed iteratively.

## What is not a current blocker

Do not stop or over-plan ordinary development work because of:

- VPS/cloud deployment or promotion;
- approved hostnames, TLS, service managers, or rollback rehearsals;
- queue-freeze/ownership evidence for production;
- high availability, production monitoring, distributed infrastructure, or
  release packaging;
- exhaustive deferred device journeys or full v1/v2 parity;
- other production-hardening caveats that the user did not ask to address.

Those can be handled later if the project actually moves toward deployment.

## Safety and authority code

Keep existing safety, authentication, provenance, idempotency, and authority
boundaries unless the user explicitly asks to change them. They are useful code
properties, but during local development they should be explained as behavior
or test constraints—not used to replace a requested real local experiment with
an abstract deployment review.

## Testing mode

When the user says “test it for real,” interpret that as: run the current Agent
K locally with the configured provider(s) and dev/test data, then inspect the
actual analysis and app behavior. Use a dry-run only when it is requested or
when the real provider/test path is genuinely unavailable, and say so plainly.
