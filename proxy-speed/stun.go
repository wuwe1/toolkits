package main

// A STUN binding request (RFC 8489) is the smallest question a public UDP server answers: 20
// bytes out, the same transaction id back.

const stunHeader = 20

var stunCookie = [4]byte{0x21, 0x12, 0xa4, 0x42}

type transaction [12]byte

func stunRequest(id transaction) []byte {
	d := make([]byte, stunHeader)
	d[1] = 0x01 // binding request, no attributes
	copy(d[4:8], stunCookie[:])
	copy(d[8:], id[:])
	return d
}

// stunAnswer reads the transaction id of a binding success response.
func stunAnswer(d []byte) (transaction, bool) {
	var id transaction
	if len(d) < stunHeader || d[0] != 0x01 || d[1] != 0x01 || [4]byte(d[4:8]) != stunCookie {
		return id, false
	}
	copy(id[:], d[8:stunHeader])
	return id, true
}
