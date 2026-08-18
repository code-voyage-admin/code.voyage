from fastapi import FastAPI
from app.api.shipments import router as shipments_router

app = FastAPI(title="Shipping Service")
app.include_router(shipments_router)


@app.get("/health")
def health():
    return {"ok": True}
