# Order Architecture

The Order Service receives checkout requests through the API Gateway, reserves stock in the
Inventory Service and persists orders in Order DB. Placed orders emit `order.placed` on Kafka,
consumed by the Inventory Service, the Shipping Service and the Search Indexer.
