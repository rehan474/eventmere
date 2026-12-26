# @eventmere/worker

Node.js and TypeScript worker placeholder for M0. It will claim leased deliveries from PostgreSQL, deliver with the published retry policy, and move exhausted deliveries to the DLQ.
