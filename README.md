# Canvas Art Ref

Inspired by [PureRef](https://www.pureref.com/handbook/images/organize/), you can use obsidian canvases with this plugin to easily manage references.

![Arrange images → Optimal packs a messy group of references into a small box](docs/images/arrange.gif)

## Image actions

Create an Obsidian group or make a selection with your cursor and right click it to get the following options:

| Menu | Options |
| --- | --- |
| **Arrange images** | Optimal, By name, By path, By order, By addition, Randomly |
| **Align images** | Left, Right, Top, Bottom, Stack, Distribute horizontal, Distribute vertical |
| **Normalize images** | Height, Width, Size, Area, Scale, Scale selection… |
| **Compact images** | Arrange and resize images into one solid block |
| **Optimize group** | Fit a group's boundary to its contents |

![Normalize images → Height, then Arrange images, turns a pile of images into even rows](docs/images/normalize.gif)

- **Optimal** packs images into the smallest box it can find without changing how large they appear. It trims blank space in their cards and works around other cards.
- **By name**, **By path**, **By order**, **By addition** and **Randomly** lay images out in rows. Repeat a sort to reverse it.
- **By order** follows the order you selected the cards in. **By addition** follows the order the plugin first saw each card.
- **Normalize** matches the **From first** image or the **Average**, chosen at the top of the submenu. **Size** matches the longest side. **Scale** matches size relative to each image's resolution.
- **Stack** piles images on their shared center. **Distribute** lines them up with the spacing set in settings.

![Optimize group shrinks a loose group to fit its images](docs/images/optimize-group.gif)

**Optimize group** fits a group around everything fully inside it, including notes and nested groups, without moving its contents.

## Compact images

Right-click a group or selection and choose **Compact images** to arrange and resize everything in one step.

![Compact images turns a group with images of different sizes into one solid block](docs/images/compact.gif)

- Images form a solid block with only the spacing set in settings between them, and the group is fitted around it.
- Bigger images stay bigger as far as a solid block allows, so enlarge the important ones first.
- Images are never cropped.

## Copy images

Right-click what you want to copy, then paste it into a painting app, chat, browser or another canvas:

| Menu | Selection | Result |
| --- | --- | --- |
| **Copy image** | One image | The image as a PNG at full resolution |
| **Copy as one image** | Several cards or a group | One picture that looks like the canvas |

![Copy as one image copies a group, which is then pasted back as a single image](docs/images/copy.gif)

- **Copy as one image** includes groups, names, text cards, notes and links in your theme's colors. Empty space is transparent. Media embedded in notes and link previews are left out.
- In settings you can leave out cards, groups and file names, and change the margin and the maximum size.
- Animated GIFs copy their first frame.
- To copy with a hotkey, assign one to **Copy selected images** in **Settings → Hotkeys**. Ctrl+C still copies cards as usual.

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
