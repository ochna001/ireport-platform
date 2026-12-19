"""Resident photo provenance vocabulary shared by the coordinator and workers."""

from typing import Literal, get_args

PhotoSource = Literal["live_capture", "gallery"]
GalleryUploadReason = Literal["taken_earlier", "witness", "cctv_dashcam", "other"]
PHOTO_SOURCES = get_args(PhotoSource)
GALLERY_UPLOAD_REASONS = get_args(GalleryUploadReason)
MEDIA_FACT_PREFIXES = ("media_url:", "photo_captured_at:", "photo_source:", "gallery_upload_reason:")
GALLERY_RECENT_SECONDS = 30 * 60
