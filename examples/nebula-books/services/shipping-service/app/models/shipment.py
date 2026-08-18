from sqlalchemy import Column, String
from app.models.db import Base


class Shipment(Base):
    __tablename__ = "shipments"
    id = Column(String, primary_key=True)
    order_id = Column(String, nullable=False)
    tracking_ref = Column(String)
    status = Column(String, nullable=False)
