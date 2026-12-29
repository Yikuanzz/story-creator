//go:build ignore

package main

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"os"
)

type point struct{ x, y float64 }

func inside(x, y float64, polygon []point) bool {
	result := false
	for i, j := 0, len(polygon)-1; i < len(polygon); j, i = i, i+1 {
		a, b := polygon[i], polygon[j]
		if (a.y > y) != (b.y > y) && x < (b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x {
			result = !result
		}
	}
	return result
}

func main() {
	shapes := []struct {
		points []point
		color  color.NRGBA
	}{
		{[]point{{2, 5}, {34, 20}, {49, 10}, {38, 30}, {27, 38}, {18, 23}}, color.NRGBA{189, 59, 39, 255}},
		{[]point{{2, 5}, {27, 38}, {18, 23}}, color.NRGBA{212, 90, 54, 255}},
		{[]point{{27, 38}, {38, 30}, {49, 10}, {34, 20}}, color.NRGBA{166, 44, 30, 255}},
		{[]point{{27, 38}, {2, 41}, {19, 30}}, color.NRGBA{196, 72, 43, 255}},
		{[]point{{49, 10}, {54, 11}, {46, 16}}, color.NRGBA{224, 117, 70, 255}},
	}
	var images [][]byte
	for _, size := range []int{16, 32, 48, 256} {
		img := image.NewNRGBA(image.Rect(0, 0, size, size))
		for y := 0; y < size; y++ {
			for x := 0; x < size; x++ {
				var r, g, b, count uint32
				for sy := 0; sy < 4; sy++ {
					for sx := 0; sx < 4; sx++ {
						px := (float64(x)+(float64(sx)+.5)/4)*64/float64(size) - 5
						py := (float64(y)+(float64(sy)+.5)/4)*64/float64(size) - 9
						var c color.NRGBA
						for _, shape := range shapes {
							if inside(px, py, shape.points) {
								c = shape.color
							}
						}
						if c.A != 0 {
							r += uint32(c.R)
							g += uint32(c.G)
							b += uint32(c.B)
							count++
						}
					}
				}
				if count > 0 {
					img.SetNRGBA(x, y, color.NRGBA{uint8(r / count), uint8(g / count), uint8(b / count), uint8(count * 255 / 16)})
				}
			}
		}
		var data bytes.Buffer
		if err := png.Encode(&data, img); err != nil {
			panic(err)
		}
		images = append(images, data.Bytes())
		if size == 256 {
			if err := os.WriteFile("web/app-icon.png", data.Bytes(), 0644); err != nil {
				panic(err)
			}
		}
	}
	var ico bytes.Buffer
	write := func(v any) {
		if err := binary.Write(&ico, binary.LittleEndian, v); err != nil {
			panic(err)
		}
	}
	write(uint16(0))
	write(uint16(1))
	write(uint16(len(images)))
	offset := 6 + 16*len(images)
	for i, data := range images {
		size := []int{16, 32, 48, 256}[i] % 256
		ico.WriteByte(byte(size))
		ico.WriteByte(byte(size))
		ico.WriteByte(0)
		ico.WriteByte(0)
		write(uint16(1))
		write(uint16(32))
		write(uint32(len(data)))
		write(uint32(offset))
		offset += len(data)
	}
	for _, data := range images {
		ico.Write(data)
	}
	if err := os.WriteFile("web/app.ico", ico.Bytes(), 0644); err != nil {
		panic(err)
	}
}
