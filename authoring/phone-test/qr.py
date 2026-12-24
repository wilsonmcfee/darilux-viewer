"""sam2env/Scripts/python.exe authoring/phone-test/qr.py <address> <out.png>"""
import sys, cv2
img = cv2.QRCodeEncoder.create().encode(sys.argv[1])
img = cv2.copyMakeBorder(img, 3, 3, 3, 3, cv2.BORDER_CONSTANT, value=255)
img = cv2.resize(img, None, fx=14, fy=14, interpolation=cv2.INTER_NEAREST)
cv2.imwrite(sys.argv[2], img)
print(sys.argv[1], '->', cv2.QRCodeDetector().detectAndDecode(img)[0])
