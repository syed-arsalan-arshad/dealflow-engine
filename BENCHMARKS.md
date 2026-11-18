# Benchmarks

No performance benchmark has been run yet. Phase 1 verifies only the application foundation; it does not implement bulk processing or seed data. No numbers are estimated or claimed here.

Once the bulk workflow is implemented, the benchmark will use isolated local containers and record the hardware, software versions, data distribution, database and Redis settings, pool sizes, worker concurrency, chunk size and pacing. It will report snapshot submission latency, time and sustained throughput for a 50,000-opportunity move, interactive request p95 and p99 in the same and a different workspace, and worker termination/recovery time with checks that committed work was not duplicated. The method and actual measurements will be recorded when run.
