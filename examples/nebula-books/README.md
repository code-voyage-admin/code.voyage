# Nebula Books

A fictional online bookshop used as the Code.Voyage sample world. Entirely synthetic — no real product.

| Service | Language | Role |
|---|---|---|
| storefront | React | Customer web app |
| api-gateway | Node | Public API entry point |
| catalog-service | TypeScript | Books & authors |
| order-service | TypeScript | Order lifecycle |
| inventory-service | Go | Stock levels (Kafka consumer) |
| shipping-service | Python | Shipments via carrier API |
| review-service | TypeScript | Reviews & ratings |
| notification-worker | Node | Email / SMS |
| search-indexer | Node | Search index (Kafka consumer) |
