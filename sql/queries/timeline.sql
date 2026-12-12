-- All log lines of one order, oldest first.
SELECT *
FROM log_steps
WHERE order_id = :order_id
ORDER BY timestamp, log_id;
