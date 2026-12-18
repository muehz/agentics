# order-processing

Orders from checkout are mapped on arrival. The nightly batch job (02:00 UTC) imports the previous day's marketplace orders with `npm run import`. Production logs for the last day are in `logs/`.
