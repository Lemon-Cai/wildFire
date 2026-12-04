"""Build the offline Linfen land-cover raster from ESA WorldCover 2021 v200.

Requires rasterio, numpy and Pillow. Run from any directory.
"""

import json
from pathlib import Path

import numpy as np
from PIL import Image
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.warp import reproject


def main():
    output = Path(__file__).resolve().parents[1] / "assets" / "maps"
    # Include the buffer needed when the workbench centers the grid on a city edge.
    bounds = [110.2, 35.27, 112.76, 37.05]
    width, height = 2304, 1980
    transform = from_bounds(*bounds, width, height)
    classes = np.zeros((height, width), dtype=np.uint8)
    base_url = "https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map"

    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_TIMEOUT="45"):
        for tile in ("N33E108", "N33E111", "N36E108", "N36E111"):
            url = f"{base_url}/ESA_WorldCover_10m_2021_v200_{tile}_Map.tif"
            with rasterio.open(url, overview_level=2) as source:
                reproject(
                    rasterio.band(source, 1),
                    classes,
                    dst_transform=transform,
                    dst_crs="EPSG:4326",
                    dst_nodata=0,
                    init_dest_nodata=False,
                    resampling=Resampling.nearest,
                )

    if np.any(classes == 0):
        raise ValueError("WorldCover has missing cells in the Linfen calculation extent")
    Image.fromarray(classes).save(output / "linfen-landcover.png", optimize=True)
    (output / "linfen-landcover.json").write_text(json.dumps({"bounds": bounds}) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
