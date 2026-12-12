-- The problems found in this file, biggest first.
SELECT rule,
       culprit,
       title,
       COUNT(*)        AS orders,
       MIN(started_at) AS first_seen,
       MAX(started_at) AS last_seen
FROM order_verdicts
WHERE rule <> 'HEALTHY'
GROUP BY rule
ORDER BY orders DESC;
