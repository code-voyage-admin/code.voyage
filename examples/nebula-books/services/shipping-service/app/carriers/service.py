import os
import httpx
from app.models.shipment import Shipment
from app.models.db import SessionLocal

CARRIER_URL = "https://api.starcarrier.example/v1/labels"


class ShipmentService:
    def create(self, order_id: str) -> dict:
        resp = httpx.post(CARRIER_URL, json={"order": order_id}, headers={"X-API-KEY": os.environ["CARRIER_API_KEY"]})
        session = SessionLocal()
        s = Shipment(order_id=order_id, tracking_ref=resp.json()["id"], status="LABEL_CREATED")
        session.add(s)
        session.commit()
        return {"id": s.id, "status": s.status}

    def get(self, shipment_id: str) -> dict:
        session = SessionLocal()
        s = session.query(Shipment).get(shipment_id)
        return {"id": s.id, "status": s.status}

    def handle_webhook(self, payload: dict) -> dict:
        session = SessionLocal()
        s = session.query(Shipment).filter_by(tracking_ref=payload["id"]).first()
        s.status = self._map_status(payload["status"])
        session.commit()
        return {"ok": True}

    def _map_status(self, status: str) -> str:
        return {"delivered": "DELIVERED", "lost": "LOST"}.get(status, "IN_TRANSIT")
