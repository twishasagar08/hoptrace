-- How many orders each culprit is responsible for.
SELECT culprit,
       COUNT(*) AS orders
FROM order_verdicts
GROUP BY culprit
ORDER BY orders DESC;
