from fastapi import APIRouter
from app.carriers.service import ShipmentService

router = APIRouter(prefix="/shipping")
service = ShipmentService()


@router.post("/shipments")
def create_shipment(order_id: str):
    return service.create(order_id)


@router.get("/shipments/{shipment_id}")
def get_shipment(shipment_id: str):
    return service.get(shipment_id)


@router.post("/webhooks/carrier")
def carrier_webhook(payload: dict):
    return service.handle_webhook(payload)
