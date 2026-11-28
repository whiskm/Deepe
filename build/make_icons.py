from PIL import Image, ImageDraw
import base64, io

def make(size):
    img = Image.new("RGBA", (size, size), (0,0,0,0))
    d = ImageDraw.Draw(img)
    s = size / 32.0
    # body circle
    d.ellipse([2*s, 3*s, 30*s, 31*s], fill=(139,92,246,255))
    # ears / little tufts
    d.polygon([(8*s,6*s),(11*s,0*s),(14*s,6*s)], fill=(124,77,235,255))
    d.polygon([(18*s,6*s),(21*s,0*s),(24*s,6*s)], fill=(124,77,235,255))
    # eyes
    d.ellipse([9*s,13*s,14*s,19*s], fill=(255,255,255,255))
    d.ellipse([18*s,13*s,23*s,19*s], fill=(255,255,255,255))
    d.ellipse([10.6*s,15*s,13.2*s,18.4*s], fill=(42,27,87,255))
    d.ellipse([19.6*s,15*s,22.2*s,18.4*s], fill=(42,27,87,255))
    # smile
    d.arc([13*s,21*s,19*s,26*s], start=15, end=165, fill=(255,255,255,230), width=max(1,int(1.6*s)))
    return img

big = make(256)
big.save("D:/AI Work Region/DeepSeek/deepe/build/icon.png")
tray = make(32)
tray.save("D:/AI Work Region/DeepSeek/deepe/build/tray.png")
buf = io.BytesIO(); tray.save(buf, format="PNG")
print("TRAY_B64=" + base64.b64encode(buf.getvalue()).decode())
