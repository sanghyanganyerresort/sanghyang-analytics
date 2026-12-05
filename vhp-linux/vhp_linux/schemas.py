"""Skema Pydantic v2 untuk kontrak API modern (/api/v1) dan spesifikasi OpenAPI 3.1.0."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class ProblemDetails(BaseModel):
    """Format galat terstruktur kompatibel RFC 9457 sekaligus mempertahankan kunci error & code."""

    type: str = Field(default="about:blank")
    title: str
    status: int
    detail: str
    error: str
    code: str
    request_id: str


class RoomCategoryUpsertRequest(BaseModel):
    code: str = Field(min_length=1, max_length=10, examples=["PV"])
    description: str = Field(min_length=1, examples=["Presidential Villa"])
    base_rate: float = Field(default=0.0, ge=0.0, examples=[1500000.0])
    max_occupancy: int = Field(default=2, ge=1, examples=[2])


class RoomCreateRequest(BaseModel):
    room_no: str = Field(min_length=1, examples=["104"])
    category_code: str = Field(min_length=1, max_length=10, examples=["SD"])
    floor: str = Field(default="", examples=["Lantai/Blok 1"])
    notes: str = Field(default="", examples=["Pemandangan taman"])


class RoomStatusPatchRequest(BaseModel):
    hk_status: Literal["VC", "VD", "OC", "OD", "OOO", "OS"] | None = None
    category_code: str | None = None
    notes: str | None = None
    version: int | None = Field(default=None, ge=1)


class GuestCreateRequest(BaseModel):
    full_name: str = Field(min_length=1)
    id_number: str = Field(default="")
    phone: str = Field(default="")
    email: str = Field(default="")
    company: str = Field(default="")
    nationality: str = Field(default="ID")
    vip_flag: bool = Field(default=False)
    notes: str = Field(default="")


class ReservationCreateRequest(BaseModel):
    gastnr: int | None = Field(default=None, ge=1)
    guest_name: str | None = None
    phone: str = Field(default="")
    company: str = Field(default="")
    nationality: str = Field(default="ID")
    category_code: str = Field(min_length=1, examples=["SD"])
    segment_code: str = Field(default="01", examples=["01"])
    room_no: str | None = Field(default=None, examples=["105"])
    arrival_date: str = Field(examples=["2026-11-23"])
    departure_date: str = Field(examples=["2026-11-25"])
    adults: int = Field(default=1, ge=1)
    children: int = Field(default=0, ge=0)
    room_rate: float = Field(default=0.0, ge=0.0)
    notes: str = Field(default="")


class ReservationCheckInRequest(BaseModel):
    room_no: str | None = None
    post_first_night: bool = Field(default=True)
    operator_id: str = Field(default="FO")
    version: int | None = Field(default=None, ge=1)


class ReservationActionRequest(BaseModel):
    reason: str = Field(default="")
    version: int | None = Field(default=None, ge=1)


class FolioLinePostRequest(BaseModel):
    mode: Literal["CHARGE", "PAYMENT"] = Field(default="CHARGE")
    art_no: str = Field(min_length=1)
    description: str = Field(default="")
    department: str = Field(default="")
    tx_date: str | None = None
    qty: float = Field(default=1.0, gt=0.0)
    unit_price: float | None = Field(default=None, gt=0.0)
    amount: float | None = Field(default=None, gt=0.0)
    taxable: bool | None = None
    operator_id: str = Field(default="CASHIER")
    reference_no: str = Field(default="")
    version: int | None = Field(default=None, ge=1)


class PosTransactionCreateRequest(BaseModel):
    tx_date: str | None = None
    tx_time: str | None = None
    department: str = Field(min_length=1, examples=["d'Bistro"])
    art_no: str = Field(min_length=1, examples=["1621"])
    description: str = Field(min_length=1)
    table_no: str = Field(default="1")
    bill_no: str = Field(default="")
    qty: int = Field(default=1)
    amount: float
    operator_id: str = Field(default="POS")
    guest_name: str = Field(default="")
    order_taker: str = Field(default="")
    room_no: str = Field(default="")
    fo_article: str = Field(default="")
    transfer_to_room: bool = Field(default=False)
    taxable: bool = Field(default=False)


class InventoryReceivingCreateRequest(BaseModel):
    receive_date: str | None = None
    store_no: str = Field(default="01")
    art_no: str = Field(min_length=1)
    description: str = Field(min_length=1)
    unit: str = Field(default="Pcs")
    main_group: str = Field(default="FOOD")
    supplier_name: str = Field(min_length=1)
    doc_no: str = Field(min_length=1)
    delivery_note: str = Field(default="")
    operator_id: str = Field(default="INV")
    unit_price: float = Field(gt=0.0)
    qty: float = Field(gt=0.0)


class NightAuditRequest(BaseModel):
    audit_date: str | None = Field(default=None, examples=["2026-11-23"])


class HotelConfigPatchRequest(BaseModel):
    hotel_name: str | None = None
    address: str | None = None
    phone: str | None = None
    currency: str | None = None
    total_rooms: int | None = Field(default=None, ge=1, le=5000)
    service_charge_rate: float | None = Field(default=None, ge=0.0, le=1.0)
    gov_tax_rate: float | None = Field(default=None, ge=0.0, le=1.0)
    business_date: str | None = None


class CloudQueryRequest(BaseModel):
    procedure: str = Field(min_length=1, examples=["read-todaybl.p"])
    inputs: dict[str, Any] | None = Field(default=None, examples=[{"case-type": 1}])
    params: list[dict[str, Any]] | None = Field(default=None)


class CloudBatchCallItem(BaseModel):
    id: str | None = Field(default=None, examples=["today"])
    procedure: str = Field(min_length=1, examples=["read-todaybl.p"])
    inputs: dict[str, Any] | None = Field(default=None)


class CloudBatchRequest(BaseModel):
    calls: list[CloudBatchCallItem] = Field(min_length=1, max_length=40)


class CloudSyncRequest(BaseModel):
    procedures: list[str] | None = Field(
        default=None,
        examples=[["read-todaybl.p", "read-hotelinfobl.p", "read-zimkategbl.p", "read-zimmerbl.p"]],
    )


SCHEMA_MODELS: dict[str, type[BaseModel]] = {
    "ProblemDetails": ProblemDetails,
    "RoomCategoryUpsertRequest": RoomCategoryUpsertRequest,
    "RoomCreateRequest": RoomCreateRequest,
    "RoomStatusPatchRequest": RoomStatusPatchRequest,
    "GuestCreateRequest": GuestCreateRequest,
    "ReservationCreateRequest": ReservationCreateRequest,
    "ReservationCheckInRequest": ReservationCheckInRequest,
    "ReservationActionRequest": ReservationActionRequest,
    "FolioLinePostRequest": FolioLinePostRequest,
    "PosTransactionCreateRequest": PosTransactionCreateRequest,
    "InventoryReceivingCreateRequest": InventoryReceivingCreateRequest,
    "NightAuditRequest": NightAuditRequest,
    "HotelConfigPatchRequest": HotelConfigPatchRequest,
    "CloudQueryRequest": CloudQueryRequest,
    "CloudBatchCallItem": CloudBatchCallItem,
    "CloudBatchRequest": CloudBatchRequest,
    "CloudSyncRequest": CloudSyncRequest,
}
