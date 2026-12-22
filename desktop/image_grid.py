"""Read the photo grid from the rendered editor and compare it to the selected assets."""
from .config import ExecutorError
from .ocr import normalize_ocr_text


def editor_photos(frame, result, paths):
    import cv2
    import numpy as np
    from PIL import Image, ImageOps

    width, height, rows = frame
    rgb = np.frombuffer(b''.join(rows), dtype=np.uint8).reshape(height, width, 3)
    label = [line.bbox for line in result.lines if normalize_ocr_text(line.text) == '提醒谁看']
    buttons = {}
    for token in ('取消', '发表'):
        matches = [line.bbox for line in result.lines if normalize_ocr_text(line.text) == token]
        if len(matches) != 1:
            raise ExecutorError('UPLOAD_FAILED', '未识别图片编辑器按钮')
        buttons[token] = matches[0]
    bottom = label[0].y if len(label) == 1 else buttons['取消'].y
    mask = cv2.inRange(rgb[:bottom], (239, 239, 239), (241, 241, 241))
    count, _, stats, _ = cv2.connectedComponentsWithStats(mask)
    slots = []
    for x, y, w, h, area in stats[1:count].tolist():
        if w < 50 or w > width // 3 or abs(w-h) > 3 or area < w*h*.92:
            continue
        cx, cy = x+w//2, y+h//2
        # The add tile contains a gray plus; a flat square elsewhere is insufficient.
        if all(np.max(rgb[cy+dy, cx+dx]) < 225 for dx,dy in ((0,0),(w//12,0),(0,h//12))) and (
                np.min(rgb[cy+h//12,cx+w//12]) >= 238):
            slots.append((x,y,w,h))
    refs = []
    for path in paths:
        with Image.open(path) as image:
            refs.append(np.asarray(ImageOps.fit(ImageOps.exif_transpose(image).convert('RGB'), (48,48)),
                                   dtype=np.float32))
    if len(refs) == 9 and not slots:
        # Full grids have no add tile. Locate the first photo visually, then verify all nine cells.
        submit, cancel = buttons['发表'].center, buttons['取消'].center
        span = cancel[0]-submit[0]
        mid = (submit[0]+cancel[0])//2
        if 20 < span < width//2:
            for side in range(round(span*.76),round(span*.84)+1,2):
                ref = cv2.resize(refs[0].astype(np.uint8),(side,side))
                x0, x1 = max(0,mid-2*side), min(width,mid-side//3)
                search = rgb[:bottom,x0:x1]
                if min(search.shape[:2]) < side:
                    continue
                _,_,(dx,y),_=cv2.minMaxLoc(cv2.matchTemplate(search,ref,cv2.TM_SQDIFF_NORMED))
                for gap in range(max(2,round(side*.03)),round(side*.075)+1):
                    if _grid_matches(rgb,refs,x0+dx,y,side,side,gap):
                        return 9,y
    if len(slots) != 1 or len(refs) >= 9:
        raise ExecutorError('UPLOAD_FAILED', '无法通过添加格核验全部缩略图')
    x,y,w,h = slots[0]
    index = len(refs)
    for gap in range(max(2,round(w*.03)), round(w*.075)+1):
        left = x - (index%3)*(w+gap)
        top = y - (index//3)*(h+gap)
        if left < 0 or top < 0:
            continue
        if _grid_matches(rgb,refs,left,top,w,h,gap):
            return len(refs), top
    raise ExecutorError('UPLOAD_FAILED', '窗口中的缩略图、顺序或数量与素材不符')


def _grid_matches(rgb,refs,left,top,w,h,gap):
    import cv2
    import numpy as np
    for i,ref in enumerate(refs):
        tx,ty = left+i%3*(w+gap),top+i//3*(h+gap)
        tile = rgb[ty:ty+h,tx:tx+w]
        if tile.shape[:2] != (h,w):
            return False
        sample = cv2.resize(tile,(48,48),interpolation=cv2.INTER_AREA).astype(np.float32)
        errors = np.abs(sample-ref)
        if errors.mean() > 8 or errors.mean(axis=2).max() > 150:
            return False
    return True


def feed_photos(frame, result, text, paths):
    """Match visible photos below the freshly published caption, within its own post."""
    import cv2
    import numpy as np
    from PIL import Image, ImageOps

    lines = result.lines
    captions = [line.bbox for line in lines if normalize_ocr_text(line.text) == normalize_ocr_text(text.splitlines()[-1])]
    if len(captions) != 1:
        return False
    box = captions[0]
    width, height, rows = frame
    times = [line.bbox.y for line in lines if line.bbox.y > box.y and
             any(word in normalize_ocr_text(line.text) for word in ('刚刚', '分钟前', '秒前'))]
    if not times:
        return False
    top = box.y + box.height
    left = max(0,box.x-box.height)
    bottom = min(times)
    if bottom-top < 30 or width-left < 30:
        return False
    rgb = np.frombuffer(b''.join(rows),dtype=np.uint8).reshape(height,width,3)
    region = cv2.resize(rgb[top:bottom,left:],None,fx=.35,fy=.35,interpolation=cv2.INTER_AREA)
    occupied = []
    for path in paths:
        with Image.open(path) as image:
            im = ImageOps.exif_transpose(image).convert('RGB')
            im.thumbnail((1024,1024))
            ratios = {1., im.width / im.height}
            best, found = .025, None
            for ratio in ratios:
                for w in range(16,region.shape[1]+1,2):
                    h = round(w / ratio)
                    if h < 12 or h > region.shape[0]:
                        continue
                    template = np.asarray(ImageOps.fit(im,(w,h)))
                    if template.std(axis=(0,1)).max() < 8:
                        continue
                    scores=cv2.matchTemplate(region,template,cv2.TM_SQDIFF_NORMED)
                    for ox,oy,ow,oh in occupied:
                        scores[max(0,oy-h+1):oy+oh,max(0,ox-w+1):ox+ow]=1
                    score,_,pos,_=cv2.minMaxLoc(scores)
                    if score < best:
                        best,found=score,(*pos,w,h)
        if found is None:
            return False
        occupied.append(found)
    return True
