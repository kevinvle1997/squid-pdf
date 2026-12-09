from __future__ import annotations

# A long account of a problem, with its steps, fits; a document pasted whole doesn't.
MAX_FEEDBACK_CHARS = 4000
# The browser sends the last few it was answered; more is no browser of ours.
MAX_REQUEST_IDS = 10
# Far past a request id, a link to the source or a browser's name: longer is padding.
MAX_SENT_WITH_CHARS = 400
# As much of the feedback as a subject holds, so each email is told apart in an inbox.
SUBJECT_START_CHARS = 60
