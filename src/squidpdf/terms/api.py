from __future__ import annotations

from fastapi import APIRouter, Request

from squidpdf.terms.types import Terms

router = APIRouter(prefix="/api/terms")


@router.get("")
async def terms(request: Request) -> Terms | None:
    return request.app.state.terms
