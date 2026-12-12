-- STEP 1: LABEL every log line.
-- A raw log line only says "incoming POST" or "outgoing GET".
-- This view adds what the line means in a payment (step), which hop it belongs to,
-- and the payment status the gateway reported on that line, if any.

CREATE VIEW log_steps AS
SELECT labelled.*,
       CASE step
         WHEN 'MERCHANT_REQUEST' THEN 1
         WHEN 'PAYMENT_CALL'     THEN 2
         WHEN 'STATUS_CHECK'     THEN 4
         WHEN 'GATEWAY_WEBHOOK'  THEN 4
         WHEN 'MERCHANT_WEBHOOK' THEN 5
       END AS hop,
       CASE step
         WHEN 'STATUS_CHECK'    THEN json_extract(res_body, '$.status')      -- the gateway's answer to our question
         WHEN 'GATEWAY_WEBHOOK' THEN json_extract(req_body, '$.status')      -- what the gateway came to tell us
       END AS gateway_said,
       CASE step
         WHEN 'STATUS_CHECK'    THEN json_extract(res_body, '$.error_code')
         WHEN 'GATEWAY_WEBHOOK' THEN json_extract(req_body, '$.error_code')
       END AS error_code
FROM (
  SELECT api_logs.*,
         CASE
           WHEN action = 'INCOMING_REQUEST' AND counterparty = 'merchant' AND method = 'POST' THEN 'MERCHANT_REQUEST'  -- merchant creates the order / starts the payment
           WHEN action = 'OUTGOING_REQUEST' AND counterparty = 'gateway'  AND method = 'POST' THEN 'PAYMENT_CALL'      -- we ask the gateway to start the payment
           WHEN action = 'OUTGOING_REQUEST' AND counterparty = 'gateway'  AND method = 'GET'  THEN 'STATUS_CHECK'      -- we ask the gateway "what is the status?"
           WHEN action = 'INCOMING_REQUEST' AND counterparty = 'gateway'                      THEN 'GATEWAY_WEBHOOK'   -- the gateway tells us the result
           WHEN action = 'OUTGOING_REQUEST' AND counterparty = 'merchant'                     THEN 'MERCHANT_WEBHOOK'  -- we tell the merchant the result
           ELSE 'OTHER'                                                                                               -- e.g. the merchant reading the order afterwards
         END AS step
  FROM api_logs
) AS labelled;
