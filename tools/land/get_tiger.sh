#!/bin/sh
# Fetches the Census road lines and blocks round the seven dams (public domain) into a folder:
#     sh tools/land/get_tiger.sh <folder>       then: python3 tools/land/build_towns.py <folder>
LAND=$(cd "$(dirname "$0")/../../data/land" && pwd)
mkdir -p "${1:?give a folder}" && cd "$1" || exit 1
 UA="Mozilla/5.0 (compatible; land-prep)"; H=https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb
LAND="$LAND" python3 - > boxes.txt <<'P'
import json,os,math
for s in ['SHA','FOL','ORO','CLE','NML','DNP','BER']:
    j=json.load(open(os.environ['LAND']+f'/{s}.json'));g=j['grids'][2];kx=111320*math.cos(math.radians(j['lat']));ky=111000
    print(s,*[round(v,4) for v in (j['lon']+g['west']/kx,j['lat']+(g['north']-(g['rows']-1)*g['step'])/ky,j['lon']+(g['west']+(g['cols']-1)*g['step'])/kx,j['lat']+g['north']/ky)])
P
cat boxes.txt
while read s w a e n; do
 q(){ # out service/layer fields
  curl -sS -m 100 -A "$UA" -G "$H/$2/query" --data-urlencode "geometry=$w,$a,$e,$n" -d geometryType=esriGeometryEnvelope -d inSR=4326 -d outSR=4326 -d spatialRel=esriSpatialRelIntersects --data-urlencode "where=$4" -d "outFields=$3" -d maxAllowableOffset=0.00003 -d geometryPrecision=6 -d f=geojson -o $s-$1.geojson -w "$s $1 %{http_code} %{size_download}\n"; }
 q prim Transportation/MapServer/2 NAME,MTFCC 1=1
 q sec Transportation/MapServer/6 NAME,MTFCC 1=1
 q loc Transportation/MapServer/8 NAME,MTFCC 1=1
 q blk Tracts_Blocks/MapServer/12 "*" "HU100>0"
done < boxes.txt
