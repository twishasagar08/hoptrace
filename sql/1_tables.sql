-- STEP 0: the tables.
-- api_logs is the only input. Everything else is worked out from it.

CREATE TABLE api_logs (
  log_id       INTEGER PRIMARY KEY,  -- row number in the file
  timestamp    TEXT    NOT NULL,     -- when the call happened, e.g. 2026-11-05 13:35:43.168
  order_id     TEXT    NOT NULL,     -- the merchant's order this call belongs to
  action       TEXT    NOT NULL,     -- INCOMING_REQUEST (someone called us) or OUTGOING_REQUEST (we called someone)
  counterparty TEXT    NOT NULL,     -- who was on the other side: merchant or gateway
  method       TEXT    NOT NULL,     -- GET or POST
  url          TEXT    NOT NULL,
  res_code     INTEGER NOT NULL,     -- HTTP answer: 2xx = fine, 4xx = the caller's request was wrong, 5xx = the server failed
  latency_ms   INTEGER NOT NULL,     -- how long the answer took
  req_body     TEXT,                 -- what was sent (JSON)
  res_body     TEXT                  -- what came back (JSON)
);

-- The five hops of a payment, in the order they happen.
CREATE TABLE hops (
  hop        INTEGER PRIMARY KEY,
  from_party TEXT NOT NULL,
  to_party   TEXT NOT NULL,
  question   TEXT NOT NULL,  -- what we check at this hop
  when_ok    TEXT NOT NULL   -- sentence shown when the hop is fine
);
INSERT INTO hops VALUES
  (1, 'merchant',     'orchestrator', 'Did we accept the merchant''s request?',       'Yes. Every request from the merchant got a success answer.'),
  (2, 'orchestrator', 'gateway',      'Did the gateway start the payment?',            'Yes. The gateway answered in {payment_call_ms} ms.'),
  (3, 'gateway',      'bank',         'Did the customer and both banks approve it?',   'Yes. The gateway reported {final_status}.'),
  (4, 'gateway',      'orchestrator', 'Did the result reach us on time?',              'Yes. {final_status} reached us {waited} after the order was created.'),
  (5, 'orchestrator', 'merchant',     'Did the merchant get the result?',              'Yes. The merchant''s server confirmed our webhook.');

-- The rule book: one row per problem we know how to recognise.
-- {words in braces} are filled in from the order's facts.
CREATE TABLE rule_book (
  rule      TEXT PRIMARY KEY,
  hop       INTEGER,          -- the hop that broke (NULL when nothing broke)
  culprit   TEXT NOT NULL,    -- customer, merchant, orchestrator, gateway, bank or none
  title     TEXT NOT NULL,
  why       TEXT NOT NULL,
  next_step TEXT NOT NULL
);
INSERT INTO rule_book VALUES
  ('MERCHANT_BAD_REQUEST', 1, 'merchant',
   'The merchant sent a request we had to reject',
   'We answered {merchant_requests_rejected} of the merchant''s requests with a 4xx error. A 4xx means the request itself was wrong (a bad field, a bad signature or a missing key), so the payment never started.',
   'Open the highlighted line, read the error in res_body, and send the merchant the exact field to fix along with a working sample request.'),

  ('ORCHESTRATOR_API_ERROR', 1, 'orchestrator',
   'Our own API failed on the merchant''s request',
   'We answered the merchant with a 5xx error. A 5xx means our server failed. The merchant''s request was fine.',
   'Raise it with our engineering team with the order ID and timestamp. Tell the merchant the failure was on our side and that they can retry.'),

  ('CUSTOMER_LEFT_EARLY', 2, 'customer',
   'The customer never started the payment',
   'The order was created, but we never called a gateway for it. The customer left before choosing how to pay.',
   'Nothing is broken. If one merchant has many orders like this, look at their checkout page for the step where customers leave.'),

  ('GATEWAY_TIMEOUT', 2, 'gateway',
   'The gateway did not answer when we tried to start the payment',
   'Our call to the gateway came back with a 5xx error after {payment_call_ms} ms. The customer never saw a payment page, so no money moved.',
   'Check whether other orders on this gateway failed in the same minutes. If they did, send payments through another gateway and ask this gateway for its incident report.'),

  ('CUSTOMER_FAILED', 3, 'customer',
   'The customer could not complete the payment',
   'The gateway reported FAILED with the reason {error_code}. That reason is on the customer''s side: a wrong PIN, not enough balance, a failed OTP, or they closed the page.',
   'Nothing to fix on our side. The merchant can ask the customer to try again.'),

  ('SENDER_BANK_DECLINED', 3, 'bank',
   'The customer''s bank (the sender''s bank) refused the payment',
   'The gateway reported FAILED with the reason {error_code}. The customer did their part, but their own bank refused to release the money or was unavailable.',
   'Ask the gateway whether this bank is failing for other customers too. The customer can retry with another bank account or payment method.'),

  ('RECEIVER_BANK_DECLINED', 3, 'bank',
   'The merchant''s bank (the receiver''s bank) refused the payment',
   'The gateway reported FAILED with the reason {error_code}. The customer''s bank approved, but the merchant''s bank refused to take the money or was unavailable.',
   'Ask the gateway whether other payments to this merchant failed in the same way. If they did, the merchant should check its bank account (the one it receives money in) with its bank.'),

  ('ORCHESTRATOR_DROPPED_WEBHOOK', 4, 'orchestrator',
   'The gateway told us the result and we failed to save it',
   'The gateway sent its webhook, but our server answered it with a 5xx error {gateway_webhooks_we_failed} time(s). So the order is still PENDING on our side.',
   'This is our bug. Raise it with engineering, then replay the webhook or run a status check to correct the order.'),

  ('ORCHESTRATOR_NEVER_CHECKED', 4, 'orchestrator',
   'We never asked the gateway for the status',
   'The payment was started and no webhook came, yet we did not send a single status check. When the webhook is missing, asking is our job.',
   'This is our bug: the status check job did not run for this order. Raise it with engineering and trigger a status check by hand.'),

  ('GATEWAY_STATUS_STUCK', 4, 'gateway',
   'The gateway never gave us a final status',
   'We asked the gateway for the status {status_checks} times and it answered PENDING {pending_answers} times. No webhook came either, so our order is stuck in PENDING.',
   'Look up this payment on the gateway''s dashboard. If it shows SUCCESS there, the gateway''s status API and webhook were wrong: correct the order, tell the merchant, and ask the gateway why. We should also keep checking for longer before we give up.'),

  ('GATEWAY_STATUS_LATE', 4, 'gateway',
   'The gateway told us the result far too late',
   'The final status {final_status} reached us {waited} after the order was created. Before that, the gateway answered PENDING to {pending_answers} of our status checks. During that gap the merchant and the customer saw a pending payment.',
   'Ask the gateway why its webhook was delayed and why its status API kept saying PENDING. On our side, keep checking for longer than 15 minutes.'),

  ('ORCHESTRATOR_DID_NOT_NOTIFY', 5, 'orchestrator',
   'We knew the result and never told the merchant',
   'We had the final status {final_status}, but the logs show no webhook call from us to the merchant.',
   'This is our bug. Raise it with engineering and resend the webhook to the merchant.'),

  ('MERCHANT_ENDPOINT_DOWN', 5, 'merchant',
   'The merchant''s server did not accept our webhook',
   'We sent the webhook {merchant_webhooks} times and the merchant''s server never answered with a 2xx. Their system does not know the payment is {final_status}.',
   'Tell the merchant their webhook URL is failing, with the times and error codes from the highlighted lines. Resend the webhook once it is fixed, and suggest they also call our order status API as a backup.'),

  ('MERCHANT_ENDPOINT_FLAKY', 5, 'merchant',
   'The merchant''s server accepted our webhook only after retries',
   'It took {merchant_webhooks} attempts before the merchant''s server answered with a 2xx, so the merchant learned the result late.',
   'Share the failed attempts with the merchant so they can check their server''s health at those times.'),

  ('HEALTHY', NULL, 'none',
   'Nothing went wrong',
   'Every hop answered correctly and on time. Final status: {final_status}.',
   'No action needed.');
