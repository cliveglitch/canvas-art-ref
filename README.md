# Canvas Art Ref

Inspired by [PureRef](https://www.pureref.com/handbook/images/organize/), you can use obsidian canvases with this plugin to easily manage references.

![Arrange images → Optimal turns a messy pile of references into a packed collage](docs/images/arrange.gif)

## Image actions

Create an Obsidian group or make a selection with your cursor and right click it to get the following options:

| Menu | Options |
| --- | --- |
| **Arrange images** | Optimal, By name, By path, By order, By addition, Randomly |
| **Align images** | Left, Right, Top, Bottom, Stack, Distribute horizontal, Distribute vertical |
| **Normalize images** | Height, Width, Size, Area, Scale, Scale selection… |
| **Compact images** | Arrange and resize images into one solid block |
| **Optimize group** | Fit a group's boundary to its contents |

![Normalize images → Height, then Arrange images → By name](docs/images/normalize.gif)

- **Optimal** packs images into the smallest box it can find without changing how large they appear, trimming blank space in their cards, close to the shape of the current view and around any other cards.
- **By name**, **By path**, **By order**, **By addition** and **Randomly** lay images out in rows, as long as suits the shape of the current view. Repeat a sort to reverse it.
- **By order** follows selection order: selected cards first, then each group's images top to bottom, left to right. **By addition** follows the order the plugin first saw each card.
- **Normalize** matches the **From first** image or the **Average**, chosen at the top of the submenu. **Size** matches the longest side; **Scale** matches size relative to each image's resolution.
- **Compact images** does it all at once: it arranges and resizes images into a solid block with no holes, only the spacing set in settings, and fits the group around it. Images are never cropped, and keep their sizes relative to each other as far as a solid block allows, so make the important ones bigger first. A block that is already solid stays as it is, unless its shape is far from the view's and a closer one fits.
- **Stack** piles images on their shared center. **Distribute** lines them up with the spacing set in settings.

![Optimize group shrinks a loose group to fit its images](docs/images/optimize-group.gif)

**Optimize group** fits a group around everything fully inside it, including notes and nested groups, without moving its contents.

## Copy image

Right-click a single image and choose **Copy image** to put it on the system clipboard, ready to paste into a painting app, chat or browser. Ctrl+C stays Canvas's own copy of cards.

Images are copied as PNG at their full resolution. Animated GIFs copy their first frame.

Select several images, cards or a group and choose **Copy as one image** to copy them as a single picture that looks like the canvas: group frames and names, image frames and file names, and text cards, notes and links in your theme's colors. A group brings everything fully inside it. Empty space is transparent.

- Card text keeps its headings, emphasis, lists, checkboxes, quotes and code. Images and other media embedded in notes, note properties, and link previews are left out; a link card shows its address.
- Turn off **Copy cards and groups** in settings to copy only the images, without frames or names.
- Turn off **Copy image file names** to leave the names above images out, and set **Copy as one image margin** (16 canvas pixels by default) for transparent space around the picture.
- The picture matches the resolution of the sharpest image, and is at least twice canvas size when it has cards, up to the **Copy as one image size** setting (4096 pixels on the longest side by default). Larger sizes take longer to copy and paste.

Both are the **Copy selected images** command, so one hotkey, set in **Settings → Hotkeys**, does either: a single image is copied as itself, and anything more as one image.

## Asset folders

![The Canvas folders dialog](docs/images/canvas-folders.png)

- **Images folder**: you can specify where obsidian can put your newly inserted images, be pasted or dragging from outside the vault.
- **Notes folder**: same but with note files created in the canvas.

You can set defaults in **Settings → Canvas Art Ref**. 
If you want to override them for one specific canvas, right-click empty space and choose **Canvas folders…**. Leave a field blank to inherit from defaults, or enter `/` for the vault root.

## Development

```sh
npm install
npm run build
npm run lint
npm test
```

Live testing, native checks and releasing are covered in [docs/development.md](docs/development.md).

## License

[MIT](LICENSE)
