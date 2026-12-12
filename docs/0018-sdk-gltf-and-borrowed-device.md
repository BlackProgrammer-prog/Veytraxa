# ADR 0018 | Optional glTF and host GPU devices

Status: accepted for release candidate. Keep v1 manifests and previous policy behavior. Use the r182 GLTFLoader in the isolated `veytraxa/three/gltf` export. External resources are supplied explicitly. Preserve AnimationMixer bindings and standard Three.js skin and morph semantics. The handle owns its parsed scenes and frees their resources.

A host may share its device with the native engine and Three WebGPURenderer. Each renderer owns its own resources. The SDK unsubscribes its device-loss listener and leaves a borrowed device live on disposal. A same-device queue is the supported interoperability boundary for this release. The compiled data geometry companion remains the portable public API for Three, including WebGL.
