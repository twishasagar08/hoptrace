-- STEP 2: COUNT the facts.
-- One row per order. Each column is a plain fact counted from that order's log lines.
-- No judgement happens here: this view only says what the logs contain.

CREATE VIEW order_facts AS
SELECT order_id,
       MIN(timestamp) AS started_at,
       COUNT(*)       AS log_lines,

       -- Hop 1: merchant -> orchestrator
       COUNT(CASE WHEN step = 'MERCHANT_REQUEST' AND res_code BETWEEN 400 AND 499 THEN 1 END) AS merchant_requests_rejected,
       COUNT(CASE WHEN step = 'MERCHANT_REQUEST' AND res_code >= 500              THEN 1 END) AS merchant_requests_crashed,

       -- Hop 2: orchestrator -> gateway
       COUNT(CASE WHEN step = 'PAYMENT_CALL'                     THEN 1 END)        AS payment_calls,
       COUNT(CASE WHEN step = 'PAYMENT_CALL' AND res_code >= 500 THEN 1 END)        AS payment_calls_failed,
       MAX(CASE WHEN step = 'PAYMENT_CALL' THEN latency_ms END)                     AS payment_call_ms,

       -- Hop 3 and 4: the result, and how it travelled back to us.
       -- A result only counts if we accepted the line (answered below 300).
       COUNT(CASE WHEN step = 'STATUS_CHECK'                              THEN 1 END) AS status_checks,
       COUNT(CASE WHEN step = 'STATUS_CHECK' AND gateway_said = 'PENDING' THEN 1 END) AS pending_answers,
       COUNT(CASE WHEN step = 'GATEWAY_WEBHOOK' AND res_code >= 500       THEN 1 END) AS gateway_webhooks_we_failed,
       COALESCE(MAX(CASE WHEN gateway_said IN ('SUCCESS', 'FAILED') AND res_code < 300 THEN gateway_said END), 'PENDING') AS final_status,
       MAX(CASE WHEN gateway_said = 'FAILED' AND res_code < 300 THEN error_code END)  AS error_code,
       ROUND((julianday(MIN(CASE WHEN gateway_said IN ('SUCCESS', 'FAILED') AND res_code < 300 THEN timestamp END))
              - julianday(MIN(timestamp))) * 24 * 60, 1)                              AS minutes_to_final_status,

       -- Hop 5: orchestrator -> merchant
       COUNT(CASE WHEN step = 'MERCHANT_WEBHOOK'                                THEN 1 END) AS merchant_webhooks,
       COUNT(CASE WHEN step = 'MERCHANT_WEBHOOK' AND res_code BETWEEN 200 AND 299 THEN 1 END) AS merchant_webhooks_delivered
FROM log_steps
GROUP BY order_id;
