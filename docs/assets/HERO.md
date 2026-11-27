# The README hero

`hero.svg` is the animated image at the top of the README. `make-hero.py` builds it.

## Footage

The frames come from the video ["A woman recording audio podcast"](https://www.pexels.com/video/a-woman-recording-audio-podcast-6953426/) by [Karola G (kaboompics)](https://www.pexels.com/@karola-g) on Pexels. The Pexels license lets you use and change the video for free. The license does not require credit, but we give it here.

The scores, titles, captions and numbers in the hero are examples. They do not come from this video.

## Build the hero again

1. Download the video from Pexels to `podcast.mp4`.
2. Make the frames in `hero-frames/`:

```bash
cd docs/assets && mkdir -p hero-frames && V=podcast.mp4
for t in 2 12 22; do ffmpeg -y -ss $t -i $V -frames:v 1 -vf "crop=1741:979:250:0,scale=800:450" -q:v 6 hero-frames/player-$t.jpg; done
crop() { ffmpeg -y -ss $1 -i $V -frames:v 1 -vf "crop=608:1080:$2:0,scale=360:640" -q:v 6 hero-frames/$3.jpg; }
crop 12 576 phone-a; crop 13.6 576 phone-b; crop 3 597 back-1; crop 22.5 638 back-2
for t in 7 17 26; do ffmpeg -y -ss $t -i $V -frames:v 1 -vf "crop=1741:979:250:0,scale=192:108" -q:v 5 hero-frames/thumb-$t.jpg; done
```

3. Build the SVG:

```bash
python3 make-hero.py hero-frames
```

To change the text, the scores or the timing, edit `MOMENTS` and the `phone(...)` calls in `make-hero.py`.
