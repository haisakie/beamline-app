#!/bin/sh
# Makes the small test videos the tests use. Needs ffmpeg.
# Usage: sh test/make-fixtures.sh /tmp/beamline-fixtures
#        FIXTURES=/tmp/beamline-fixtures npm test
set -e
OUT="${1:-/tmp/beamline-fixtures}"
mkdir -p "$OUT"
cd "$OUT"
ffmpeg -y -loglevel error -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 -t 8 \
  -c:v libx264 -preset veryfast -g 60 -c:a aac -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename 'hi_%03d.ts' hi.m3u8
ffmpeg -y -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30 -f lavfi -i sine=frequency=440 -t 8 \
  -c:v libx264 -preset veryfast -g 60 -c:a aac -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_filename 'lo_%03d.ts' lo.m3u8
ffmpeg -y -loglevel error -f lavfi -i testsrc2=size=1280x720:rate=30 -t 4 -c:v libx264 -preset veryfast -movflags +faststart movie.mp4
echo "Fixtures ready in $OUT"
