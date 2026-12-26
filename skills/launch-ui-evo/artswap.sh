#!/bin/zsh
# usage: artswap.sh <topic dir>   one shared art/ folder for the topic; every v/<id>/art becomes a link to ../../art
set -eu
T=$1; cd $T
[ -d art ] && { echo "art/ already exists in $T"; exit 1; }
# every copy of a file must be the same picture
bad=$(find v -path '*/art/*' -type f -exec md5 -r {} + | awk '{n=split($2,a,"/"); f=""; for(i=4;i<=n;i++) f=f"/"a[i]; print f, $1}' | sort -u | awk '{print $1}' | uniq -d)
[ -n "$bad" ] && { echo "files differ between designs: $bad"; exit 1; }
mkdir art
for d in v/*/art(N/); do cp -pRn $d/ art/ 2>/dev/null || rsync -a --ignore-existing $d/ art/; done
# pictures the designs show, over 200 KB: resize to 400 px on the long side (about 2x the largest place a design shows them)
for f in art/*.(png|jpg|jpeg|webp)(N); do
  case $(basename $f) in ref-*) continue;; esac
  if [ $(stat -f %z $f) -gt 204800 ]; then magick $f -filter Lanczos -resize '400x400>' -strip $f.tmp.$(basename $f) && mv $f.tmp.$(basename $f) $f; echo "resized $f $(stat -f %z $f)"; fi
done
for d in v/*/art(N/); do rm -rf $d; ln -s ../../art $d; done
echo "linked $(ls -d v/*/art(N@) | wc -l) designs to $(pwd)/art ($(du -sh art | cut -f1))"
