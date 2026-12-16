-- STEP 3: DECIDE.
-- Walk the five hops in the order a payment travels. The first hop that broke is the root cause,
-- because everything after it is only a consequence.
-- A CASE checks its WHEN lines from top to bottom and stops at the first one that is true,
-- so the order of the lines below IS the order of the hops.
-- Last, the rule book's "why" sentence gets this order's numbers put into its {gaps}.

CREATE VIEW order_verdicts AS
SELECT decided.*,
       rule_book.hop,
       rule_book.culprit,
       rule_book.title,
       -- fill each {gap} in the sentence with this order's value (COALESCE, because REPLACE with NULL gives NULL)
       REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(rule_book.why,
         '{final_status}',               final_status),
         '{waited}',                     waited),
         '{error_code}',                 COALESCE(error_code, 'none')),
         '{status_checks}',              status_checks),
         '{pending_answers}',            pending_answers),
         '{payment_call_ms}',            COALESCE(payment_call_ms, 0)),
         '{merchant_webhooks}',          merchant_webhooks),
         '{merchant_requests_rejected}', merchant_requests_rejected),
         '{gateway_webhooks_we_failed}', gateway_webhooks_we_failed) AS why,
       rule_book.next_step
FROM (
  SELECT order_facts.*,
         -- how long until the final status reached us, in words: "54 seconds", "12.5 minutes", "23 hours"
         CASE
           WHEN minutes_to_final_status IS NULL THEN 'an unknown time'
           WHEN minutes_to_final_status < 1     THEN CAST(ROUND(minutes_to_final_status * 60) AS INTEGER) || ' seconds'
           WHEN minutes_to_final_status < 90    THEN minutes_to_final_status || ' minutes'
           ELSE CAST(ROUND(minutes_to_final_status / 60) AS INTEGER) || ' hours'
         END AS waited,
         CASE
           -- Hop 1: merchant -> orchestrator
           WHEN merchant_requests_rejected > 0                      THEN 'MERCHANT_BAD_REQUEST'
           WHEN merchant_requests_crashed  > 0                      THEN 'ORCHESTRATOR_API_ERROR'

           -- Hop 2: orchestrator -> gateway
           WHEN payment_calls = 0                                   THEN 'CUSTOMER_LEFT_EARLY'
           WHEN payment_calls_failed > 0                            THEN 'GATEWAY_TIMEOUT'

           -- Hop 3: the customer and the two banks (the customer's bank sends the money, the merchant's bank receives it)
           WHEN final_status = 'FAILED'
                AND error_code IN ('INVALID_UPI_PIN', 'INSUFFICIENT_FUNDS', 'AUTHENTICATION_FAILED', 'USER_DROPPED')
                                                                    THEN 'CUSTOMER_FAILED'
           WHEN final_status = 'FAILED'
                AND error_code IN ('RECEIVER_BANK_DECLINED', 'RECEIVER_BANK_UNAVAILABLE')
                                                                    THEN 'RECEIVER_BANK_DECLINED'
           WHEN final_status = 'FAILED'                             THEN 'SENDER_BANK_DECLINED'  -- any other failure reason

           -- Hop 4: gateway -> orchestrator (did the result come back, and on time?)
           WHEN final_status = 'PENDING' AND gateway_webhooks_we_failed > 0 THEN 'ORCHESTRATOR_DROPPED_WEBHOOK'
           WHEN final_status = 'PENDING' AND status_checks = 0      THEN 'ORCHESTRATOR_NEVER_CHECKED'
           WHEN final_status = 'PENDING'                            THEN 'GATEWAY_STATUS_STUCK'
           WHEN minutes_to_final_status > 15                        THEN 'GATEWAY_STATUS_LATE'

           -- Hop 5: orchestrator -> merchant
           WHEN merchant_webhooks = 0                               THEN 'ORCHESTRATOR_DID_NOT_NOTIFY'
           WHEN merchant_webhooks_delivered = 0                     THEN 'MERCHANT_ENDPOINT_DOWN'
           WHEN merchant_webhooks > merchant_webhooks_delivered     THEN 'MERCHANT_ENDPOINT_FLAKY'

           ELSE 'HEALTHY'
         END AS rule
  FROM order_facts
) AS decided
JOIN rule_book ON rule_book.rule = decided.rule;
