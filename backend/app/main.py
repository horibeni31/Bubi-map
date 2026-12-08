import logging
from contextlib import asynccontextmanager
from datetime import datetime

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel
from app.database_manager import get_bikes, get_bike, get_station, get_stations, get_station_history, get_station_events, get_station_utilization, get_station_weekly_events, get_rebalancing_report, get_usage, ensure_aggregate_tables, refresh_aggregates, get_station_flows
from app.gbfs_poller import poll_gbfs
from apscheduler.schedulers.background import BackgroundScheduler

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_aggregate_tables()
    # poll every minute, starting immediately
    scheduler = BackgroundScheduler()
    scheduler.add_job(poll_gbfs, 'interval', minutes=1, next_run_time=datetime.now(), max_instances=1, coalesce=True)
    # Precomputed statistics, a separate job so a long first fill does not hold up polling
    scheduler.add_job(refresh_aggregates, 'interval', minutes=1, next_run_time=datetime.now(), max_instances=1, coalesce=True)
    scheduler.start()
    yield
    scheduler.shutdown(wait=False)


app = FastAPI(lifespan=lifespan)


# Data model
class User(BaseModel):
    name: str
    email: str


# Temporary in-memory database
users = {}


@app.get("/bike")
def get_bikes_endpoint():
    return get_bikes()

@app.get("/bike/{bike_id}")
def get_bike_endpoint(bike_id: int):
    return get_bike(bike_id)

@app.get("/station/{station_id}")
def get_station_endpoint(station_id: str):
    station = get_station(station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="Station not found")
    return station

@app.get("/stations")
def get_stations_endpoint():
    return get_stations()

@app.get("/stations/events")
def get_station_events_endpoint(hours: int = Query(24, ge=1, le=720)):
    return get_station_events(hours)

@app.get("/analytics/usage")
def get_usage_endpoint(days: int = Query(28, ge=1, le=90), station_id: str | None = None):
    usage = get_usage(days, station_id)
    if usage is None:
        raise HTTPException(status_code=404, detail="Station not found")
    return usage

@app.get("/stations/flows")
def get_station_flows_endpoint(hours: int = Query(24, ge=1, le=720)):
    return get_station_flows(hours)

@app.get("/analytics/rebalancing")
def get_rebalancing_endpoint(days: int = Query(7, ge=1, le=30), min_share: float = Query(0.5, gt=0, le=1)):
    return get_rebalancing_report(days, min_share)

@app.get("/stations/{station_id}/history")
def get_station_history_endpoint(station_id: str, hours: int = Query(24, ge=1, le=24 * 365)):
    history = get_station_history(station_id, hours)
    if history is None:
        raise HTTPException(status_code=404, detail="Station not found")
    return history

@app.get("/stations/{station_id}/utilization")
def get_station_utilization_endpoint(station_id: str, hours: int = Query(24, ge=1, le=720)):
    utilization = get_station_utilization(station_id, hours)
    if utilization is None:
        raise HTTPException(status_code=404, detail="Station not found")
    return utilization

@app.get("/stations/{station_id}/events")
def get_station_weekly_events_endpoint(station_id: str, days: int = Query(28, ge=1, le=90)):
    events = get_station_weekly_events(station_id, days)
    if events is None:
        raise HTTPException(status_code=404, detail="Station not found")
    return events
