"""Conservative camera glyph and embedded SNS canvas recognition.

The glyph mask is from the locally verified 4.2 camera control, without user
content. Matching is scale-normalized; ambiguous or mismatched shapes fail.
"""
from .adaptive_locator import locate_controls
from .wechat4_geometry import _is_publish_green

_CAMERA_WHITE = 254

# 4.2.2 has a thin, antialiased white outline over the feed cover.
_LIGHT_INK = 240
_OUTLINE_LIGHT = (
    '.........######.........',
    '.......##########.......',
    '.......#........#.......',
    '......#..........#......',
    '.######..........######.',
    '##....................##',
    '##....................##',
    '##.......######.......##',
    '##......###..###......##',
    '##......#......#......##',
    '##.....##......##.....##',
    '##.....##......##.....##',
    '##.....##......##.....##',
    '##......##....##......##',
    '##.......######.......##',
    '##....................##',
    '##....................##',
    '##....................##',
    '.######################.',
    '..####################..',
)

_POPOUT_LIGHT = (
    '.......#################',
    '......###.............##',
    '......##...............#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '......#................#',
    '##....#................#',
    '#.....#................#',
    '#.....##...............#',
    '#.....##..............##',
    '#.....####...........###',
    '#......################.',
    '#.......................',
    '#.......................',
    '#.......................',
    '#..........#............',
    '###.......##............',
    '############............',
)

_CAMERA = (
    '........########........', '.......##########.......',
    '......############......', '.....##############.....',
    '########################', '########################', '########################',
    '#########......#########', '########........########', '########........########',
    '#######..........#######', '#######..........#######',
    '########........########', '########........########',
    '#########......#########', '##########....##########',
    '########################', '########################', '########################', '########################',
)

_CAMERA_42111 = (
    '..........####..........',
    '........########........',
    '.......##########.......',
    '......############......',
    '..####################..',
    '.######################.',
    '###########..###########',
    '#########......#########',
    '########........########',
    '#######..........#######',
    '#######..........#######',
    '#######..........#######',
    '#######..........#######',
    '#######..........#######',
    '#########......#########',
    '########################',
    '########################',
    '########################',
    '.######################.',
    '..####################..',
)

_OUTLINE_CAMERA = (
    '.......##########.......', '.......##......##.......', '......##........##......',
    '.######..........######.', '######............######', '#.....................##',
    '#..........##..........#', '#........######........#', '#.......###..###.......#',
    '#......###....###......#', '#......##......##......#', '#......##......##......#',
    '#.......##....##.......#', '#.......########.......#', '#........######........#',
    '#......................#', '#......................#', '##....................##',
    '########################', '.######################.',
)


def _camera_candidates(width, height, rows, regions, masks, foreground):
    points = {(x, y) for left, top, right, bottom in regions
              for y in range(int(height * top), int(height * bottom))
              for x in range(int(width * left), int(width * right))
              if foreground(rows[y][x * 3:x * 3 + 3])}
    candidates = []
    while points:
        point = points.pop()
        stack, component = [point], [point]
        while stack:
            x, y = stack.pop()
            for adjacent in ((x-1, y), (x+1, y), (x, y-1), (x, y+1)):
                if adjacent in points:
                    points.remove(adjacent)
                    component.append(adjacent)
                    stack.append(adjacent)
        if not 100 <= len(component) <= 4000:
            continue
        left, right = min(p[0] for p in component), max(p[0] for p in component)
        top, bottom = min(p[1] for p in component), max(p[1] for p in component)
        cw, ch = right-left+1, bottom-top+1
        if not 16 <= cw <= 80 or not 14 <= ch <= 70 or not 1.1 <= cw/ch <= 1.3:
            continue
        sample = []
        for y in range(20):
            py = top + int((y + .5) * ch / 20)
            for x in range(24):
                px = left + int((x + .5) * cw / 24)
                sample.append('#' if foreground(rows[py][px*3:px*3+3]) else '.')
        score = max(sum(a == b for a, b in zip(sample, ''.join(mask))) for mask in masks)
        if score / 480 >= .94:
            candidates.append({'x': (left+right)//2, 'y': (top+bottom)//2, 'width': cw,
                               'method': 'camera-glyph', 'score': score/480})
    return candidates


def find_camera(width, height, rows, *, independent=False):
    if width <= 0 or height <= 0 or len(rows) != height or any(len(row) != width * 3 for row in rows):
        return None
    regions = [(.55, .04, .98, .20)]
    if independent:
        regions.append((.02, .01, .28, .12))
    candidates = _camera_candidates(width, height, rows, regions, (_CAMERA, _CAMERA_42111),
                                    lambda rgb: min(rgb) > _CAMERA_WHITE)
    # Below the cover the pinned toolbar uses an outlined camera on neutral white.
    toolbar_regions = []
    for region in regions:
        l, t, r, b = region
        sample_y = int(height * t)
        samples = [rows[sample_y][3*x:3*x+3] for x in
                   (int(width * (l + (r-l)*part)) for part in (.2, .5, .8))]
        if all(min(rgb) >= 235 and max(rgb)-min(rgb) <= 5 for rgb in samples):
            toolbar_regions.append(region)
    candidates.extend(_camera_candidates(width, height, rows, toolbar_regions, (_OUTLINE_CAMERA,),
                                         lambda rgb: max(rgb) < 160))
    if not candidates:
        # Independent 4.2.2 windows place the camera beside the title bar controls.
        light_regions = [(.55, .005, .98, .20), regions[1]] if independent else regions
        candidates = _camera_candidates(width, height, rows, light_regions, (_OUTLINE_LIGHT,),
                                        lambda rgb: min(rgb) > _LIGHT_INK)
        for candidate in candidates:
            candidate['lightOutline'] = True
    return candidates[0] if len(candidates) == 1 else None


_POPOUT = (
    '.......################.', '......##################',
    *('......##..............##',) * 9,
    '..#...##..............##', '###...##..............##',
    *('##....##..............##',) * 3,
    '##.....#################', '##......##############..',
    *('##......................',) * 3, '##.........##...........',
    '#############...........', '.###########............',
)


_POPOUT_42111 = (
    '..........###########...',
    '.......###############..',
    '.......#..............#.',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '.......#..............##',
    '...#...#..............##',
    '.###...#..............##',
    '.#.....#..............##',
    '##.....#..............##',
    '##.....#..............#.',
    '##.....################.',
    '##......................',
    '##......................',
    '##......................',
    '##......................',
    '.#.........#............',
    '..##########............',
    '...######...............',
)


def find_popout(width, height, rows, camera):
    """Find the two-square control on the same toolbar as the verified camera."""
    size = camera['width']
    left = camera['x'] + size
    right = min(width, camera['x'] + size * 5)
    top = max(0, camera['y'] - size)
    bottom = min(height, camera['y'] + size + 1)
    # Match both disconnected outlines, including the clear gap between them.
    light = camera.get('lightOutline', False)
    threshold = _LIGHT_INK if light else _CAMERA_WHITE
    binary = [bytes(min(row[x*3:x*3+3]) > threshold for x in range(left, right))
              for row in rows[top:bottom]]
    matches = []
    for glyph in ((_POPOUT_LIGHT,) if light else (_POPOUT, _POPOUT_42111)):
        for side in range(size - 2, size + 3):
            mask = [bytes(glyph[min(23, int((y+.5)*24/side))][min(23, int((x+.5)*24/side))] == '#'
                          for x in range(side)) for y in range(side)]
            max_errors = side * side * .04
            for y in range(len(binary) - side + 1):
                for x in range(right - left - side + 1):
                    errors = 0
                    for yy, template in enumerate(mask):
                        sample = binary[y+yy][x:x+side]
                        errors += sum(a != b for a, b in zip(template, sample))
                        if errors > max_errors:
                            break
                    else:
                        matches.append((errors/(side*side), left+x+side//2, top+y+side//2))
    if not matches:
        return None
    _, x, y = min(matches)
    if all(abs(px-x) <= 2 and abs(py-y) <= 2 for _, px, py in matches):
        return x, y
    return None


def detect_canvas(result, width, height, rows, *, independent=False):
    camera = find_camera(width, height, rows, independent=independent)
    if camera is None:
        return None
    if independent:
        return {'kind': 'independent', 'camera': camera, 'contentRect': (0, 0, width, height)}
    entry = locate_controls(result, width, height, rows).get('moments_entry')
    if entry is None:
        return None
    # The selected Moments row must be green. Its right edge is the feed boundary.
    x, y = entry['x'], entry['y']
    samples = [xx for xx in range(x, min(width//2, x + width//4))
               if _is_publish_green(tuple(rows[y][xx*3:xx*3+3]))]
    if not samples:
        return None
    edge = max(samples) + 1
    # The discovery pane can occupy less than a quarter of a maximized window.
    if edge <= entry['bbox']['x'] + entry['bbox']['width'] or edge > width*.55 or camera['x'] <= edge:
        return None
    return {'kind': 'embedded', 'camera': camera,
            'contentRect': (edge, min(height-1, camera['y']+30), width, height)}
