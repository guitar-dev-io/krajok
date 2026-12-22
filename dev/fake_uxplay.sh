#!/bin/sh
# Stands in for UxPlay -vrtp: H.264 RTP to the port in the pipeline, with one key frame at the start only, as an iPhone does. For tests only.
port=$(echo "$*" | sed 's/.*port=\([0-9]*\).*/\1/')
exec ffmpeg -v error -re -f lavfi -i testsrc2=s=1080x498:r=60 -c:v libx264 -preset ultrafast -tune zerolatency -g 99999 -sc_threshold 0 -pix_fmt yuv420p -bsf:v dump_extra -f rtp "rtp://127.0.0.1:$port?pkt_size=1200"
