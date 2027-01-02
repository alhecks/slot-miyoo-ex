#!/bin/sh
# A card's worth of made-up CDs for the music player's tests: tones, so the
# tests can tell by ear which song is playing. OUT is the card root.
set -eu
out=$1
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

art() { # file size colour colour
	ffmpeg -v error -y -f lavfi -i "gradients=s=$2:c0=$3:c1=$4:c2=0xf2e6c8:n=3:seed=7:x0=0:y0=0:x1=900:y1=900,drawgrid=w=iw/6:h=ih/6:t=6:c=black@0.25" \
		-frames:v 1 "$1"
}

song() { # file hz seconds title number album artist [ffmpeg options...]
	f=$1 hz=$2 secs=$3 title=$4 no=$5 album=$6 artist=$7
	shift 7
	mkdir -p "$(dirname "$f")"
	ffmpeg -v error -y -f lavfi -i "sine=frequency=$hz:sample_rate=44100:duration=$secs,volume=6,aformat=channel_layouts=stereo" \
		-metadata title="$title" -metadata track="$no" -metadata album="$album" \
		-metadata artist="$artist" "$@" "$f"
}

m="$out/Music"

d="$m/Three Tones"
song "$d/a.flac" 330 6 "Low" 1/3 "Three Tones" "The Oscillators" -sample_fmt s16
song "$d/b.flac" 440 6 "Middle" 2/3 "Three Tones" "The Oscillators" -sample_fmt s16
song "$d/c.mp3" 550 6 "High" 3/3 "Three Tones" "The Oscillators" -b:a 320k
art "$d/cover.jpg" 1400x1400 0x0b3c5d 0xd9593d

song "$m/Long/One/1.flac" 330 40 "Long FLAC" 1 "Long FLAC" "The Oscillators" -sample_fmt s16
art "$m/Long/One/Folder.PNG" 500x700 0x2d6a4f 0xb7e4c7
# The art inside the song, and a variable bit rate, which is what makes an MP3
# hard to seek in.
art "$tmp/in.jpg" 900x900 0x5a189a 0xff9e00
song "$tmp/plain.mp3" 330 40 "Long MP3" 1 "Long MP3" "The Oscillators" -q:a 2
mkdir -p "$m/Long/Two"
ffmpeg -v error -y -i "$tmp/plain.mp3" -i "$tmp/in.jpg" -map 0:a -map 1:v -c copy \
	-id3v2_version 3 -disposition:v attached_pic "$m/Long/Two/1.mp3"

d="$m/Come On"
i=1
for t in "An Overture for Nobody in Particular" \
	"The Long and Winding Account of How the Ferry Was Missed, Twice, and Who Was to Blame for It" \
	"Interlude" "Lake Effect" "Come On, Then (Part One: The Fair, Part Two: The Weather)" \
	"Prairie Fire" "Seven Swallows" "Night Bus" "The Tallest Building" "Decatur Street" \
	"One Last Hurrah for the Marching Band" "Small Hours" "Out of Egypt" "Coda"; do
	song "$d/$(printf %02d $i).flac" 330 5 "$t" $i "Come On, Feel the Midwest" "A Band With a Reasonably Long Name" -sample_fmt s16
	i=$((i + 1))
done
art "$d/cover.jpg" 3000x3000 0xc1121f 0x003049

# Both discs number their songs from one, and nothing says which is which.
i=330
for n in 1.01 1.02 2.01 2.02; do
	song "$m/Two Discs/$n Song.flac" $i 5 "Song $n" "${n#*.}" "Two Discs" "The Oscillators" -sample_fmt s16
	i=$((i + 110))
done

# More than fits on the player, for running through.
i=1
while [ $i -le 40 ]; do
	secs=3
	[ $i -gt 2 ] || secs=40
	song "$m/Many Songs/$(printf %02d $i).flac" 330 $secs "Number $i" $i "Many Songs" "The Oscillators" -sample_fmt s16
	i=$((i + 1))
done

# No spaces to break at, letters the label font has not got, and no cover.
i=1 hz=330
for t in "ひかりの街" "カタカナ・ブルース" "東京の夜（ライブ）" "霧と星" "Rain 雨の歌" \
	"とても長い題名の歌がひとつだけ最後に入っているので横に流れるはずです"; do
	song "$m/夏の終わり/$i $t.flac" $hz 20 "$t" $i "夏の終わりの海辺で" "音の研究所" -sample_fmt s16
	i=$((i + 1)) hz=$((hz + 110))
done

song "$m/Plain Disc/01 Only Song.mp3" 330 5 "" "" "" "" -b:a 128k -map_metadata -1

mkdir -p "$m/Scratched"
head -c 200000 /dev/urandom >"$m/Scratched/01 Nothing.flac"
printf 'not a picture' >"$m/Scratched/cover.jpg"

# Songs by themselves: one in Music, with its art inside, and one in Singles.
art "$tmp/solo.jpg" 600x600 0x14213d 0xfca311
song "$tmp/solo.mp3" 770 20 "On My Own" 1 "On My Own" "Solo Act" -b:a 192k
ffmpeg -v error -y -i "$tmp/solo.mp3" -i "$tmp/solo.jpg" -map 0:a -map 1:v -c copy \
	-id3v2_version 3 -disposition:v attached_pic "$m/Solo Act - On My Own.mp3"
song "$m/Singles/Guest.flac" 440 5 "Guest Spot" 1 "" "The Oscillators feat. Solo Act" -sample_fmt s16

p="$out/Playlists"
mkdir -p "$p"
cat >"$p/b.m3u8" <<'LIST'
#EXTM3U
#PLAYLIST:夜のドライブ
../Music/Three Tones/c.mp3
../Music/Long/One/1.flac
../Music/Not On The Card/1.flac
../Music/Solo Act - On My Own.mp3
LIST
art "$p/b.png" 500x500 0x10002b 0xe0aaff
printf 'E:\\Music\\three tones\\B.FLAC\r\nE:\\Music\\Come On\\01.flac\r\n' >"$p/Written on a PC.m3u"
printf 'Music/Three Tones/c.mp3\n' >"$p/By hand.m3u8"
printf 'Music/Not On The Card/1.flac\n' >"$p/Lost.m3u8"

# A book in one file, each chapter a tone of its own, and one in two files with
# a bit rate that varies. Those climb ten hertz a second from 300, so what is
# heard says where it is.
b="$out/Audiobooks"
mkdir -p "$b/Ann Author" "$b/Climbing"
art "$tmp/book.jpg" 800x800 0x003566 0xffd60a
cat >"$tmp/chapters.txt" <<'LIST'
;FFMETADATA1
title=The Long Walk
album=The Long Walk
artist=Ann Author
[CHAPTER]
TIMEBASE=1/1000
START=0
END=40000
title=Setting Out
[CHAPTER]
TIMEBASE=1/1000
START=40000
END=80000
title=The Middle, Where It Rains
[CHAPTER]
TIMEBASE=1/1000
START=80000
END=120000
title=Home
LIST
ffmpeg -v error -y \
	-f lavfi -i "sine=frequency=330:sample_rate=22050:duration=40" \
	-f lavfi -i "sine=frequency=440:sample_rate=22050:duration=40" \
	-f lavfi -i "sine=frequency=550:sample_rate=22050:duration=40" \
	-i "$tmp/chapters.txt" -i "$tmp/book.jpg" \
	-filter_complex "[0][1][2]concat=n=3:v=0:a=1,volume=6[a]" \
	-map "[a]" -map 4:v -map_metadata 3 -map_chapters 3 -c:v copy -disposition:v attached_pic \
	-c:a aac -b:a 64k -f ipod "$b/Ann Author/The Long Walk.m4b"
for n in 1 2; do
	ffmpeg -v error -y -f lavfi -i "aevalsrc=exprs='0.5*sin(2*PI*(300*t+5*t*t))+0.005*random(0)*gt(t\\,30)':s=44100:d=70" \
		-metadata title="Climbing" -metadata album="Climbing" -metadata artist="Bea Reader" \
		-metadata track="$n" -q:a 5 "$b/Climbing/0$n.mp3"
done

find "$out" -type f | sort
