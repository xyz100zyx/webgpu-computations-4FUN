import { decode, encode } from "jpeg-js";
import * as buffer from "buffer";
(window as any).Buffer = buffer.Buffer;

import type { BufferLike, RawImageData } from "jpeg-js";

const FILE_INPUT_ID = "fileInput";

const IMAGE_INPUT_ID = "inputImage";
const IMAGE_OUTPUT_ID = "outputImage";

interface IFilable {
  files: File[];
}

const isWithFilesObject = (value: unknown): value is IFilable => {
  if (!value || typeof value !== "object") return false;

  if ("files" in value && typeof value.files === "object") return true;

  return false;
};

function bootstrap() {
  const inputElement = document.getElementById(FILE_INPUT_ID);

  if (!inputElement) return;

  inputElement.addEventListener("change", (e) => {
    if (!isWithFilesObject(e.target)) {
      return;
    }

    const files = e.target.files;

    const imageFile = files[0];

    if (imageFile.type !== "image/jpeg") return;

    const fileReader = new FileReader();
    fileReader.addEventListener("load", () => {
      const imageInput = document.getElementById(
        IMAGE_INPUT_ID
      ) as HTMLImageElement;
      if (!imageInput) return;

      if (fileReader.result) {
        imageInput.src = fileReader.result as string;
      }
    });

    fileReader.readAsDataURL(imageFile);

    const bufferReader = new FileReader();
    bufferReader.addEventListener("load", async () => {
      const imageOutput = document.getElementById(
        IMAGE_OUTPUT_ID
      ) as HTMLImageElement;
      if (!imageOutput) return;

      const decodeData = decode(bufferReader.result, {
        useTArray: true,
        formatAsRGBA: true,
      });

      try {
        const processPixelsData = await processImage(
          new Uint8Array(decodeData.data),
          decodeData.width,
          decodeData.height
        );

        console.log({ processPixelsData });

        const resultImage: RawImageData<BufferLike> = {
          width: decodeData.width,
          height: decodeData.height,
          data: processPixelsData,
        };

        const encodedData = encode(resultImage, 100);

        let binary: string = "";
        const bytes = new Uint8Array(encodedData.data);
        const length = bytes.length;

        for (let i = 0; i < length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        let processedImageSrc: string = `data:${
          imageFile.type
        };base64,${window.btoa(binary)}`;
        console.log({ imageOutput });
        imageOutput.src = processedImageSrc;
      } catch (e: unknown) {
        console.log({ e });
      }
    });
    bufferReader.readAsArrayBuffer(imageFile);
  });
}

const processImage = async (
  data: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> => {
  try {
    if (
      !(
        "gpu" in navigator &&
        navigator.gpu &&
        typeof navigator.gpu === "object" &&
        "requestAdapter" in navigator.gpu &&
        typeof navigator.gpu.requestAdapter === "function"
      )
    )
      return data;
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();

    const IMAGE_SIZE_DATA = new Int32Array([width, height]);
    const GPU_IMAGE_SIZE_BUFFER = device.createBuffer({
      /** чтоб доступ к буфферу был не только из gpu, но из процесса нашей программы
       * + избегаем race-кондишна между CPU и GPU
       */
      mappedAtCreation: true,
      size: IMAGE_SIZE_DATA.byteLength,

      /* gpu хавает буффер только для хранения */
      usage: GPUBufferUsage.STORAGE,
    });

    new Int32Array(GPU_IMAGE_SIZE_BUFFER.getMappedRange()).set(IMAGE_SIZE_DATA);
    GPU_IMAGE_SIZE_BUFFER.unmap();

    const INPUT_PIXELS_BUFFER = device.createBuffer({
      mappedAtCreation: true,
      size: data.byteLength,
      usage: GPUBufferUsage.STORAGE,
    });
    new Uint8Array(INPUT_PIXELS_BUFFER.getMappedRange()).set(data);
    INPUT_PIXELS_BUFFER.unmap();

    const GPU_RESULT_PIXELS_BUFFER = device.createBuffer({
      /* доступ из процесса вкладки будет заркыт до тех пор, пока не высчитаем результирующий буффер пикселей  */
      mappedAtCreation: false,

      /* в конце после рассчетов копируем буффер на процик */
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,

      size: data.byteLength,
    });

    const GPU_READ_BUFFER = device.createBuffer({
      mappedAtCreation: false,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      size: data.byteLength,
    });

    const variablesLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: "read-only-storage",
          },
        }, // as GPUBindGroupLayoutEntry
        {
          binding: 1,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: "storage",
          },
        }, // as GPUBindGroupLayoutEntry
        {
          binding: 2,
          visibility: GPUShaderStage.COMPUTE,
          buffer: {
            type: "storage",
          },
        }, // as GPUBindGroupLayoutEntry
      ],
    });

    const variablesBinding = device.createBindGroup({
      layout: variablesLayout,
      entries: [
        {
          binding: 0,
          resource: {
            buffer: GPU_IMAGE_SIZE_BUFFER,
          },
        }, //  as GPUBindGroupEntry
        {
          binding: 1,
          resource: {
            buffer: INPUT_PIXELS_BUFFER,
          },
        }, //  as GPUBindGroupEntry
        {
          binding: 2,
          resource: {
            buffer: GPU_RESULT_PIXELS_BUFFER,
          },
        }, //  as GPUBindGroupEntry
      ],
    });

    const shaderSrc = await fetch("shader.wgsl");
    const shaderCode = await shaderSrc.text();
    console.log({ shaderCode });

    const shaderModule = device.createShaderModule({
      code: shaderCode,
    });

    const computingPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({
        bindGroupLayouts: [variablesLayout],
      }),
      compute: {
        module: shaderModule,
        entryPoint: "main",
      },
    });

    const commandEncoder = device.createCommandEncoder();
    for (let i = 0; i < 20; i++) {
      let passEncoder = commandEncoder.beginComputePass();
      const bindGroupIndex = i % 2;
      const computePipeline = device.createComputePipeline({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [variablesLayout],
        }),
        compute: {
          module: shaderModule,
          entryPoint: "main",
        },
      });
      passEncoder.setPipeline(computePipeline);
      passEncoder.setBindGroup(
        0,
        variablesBinding
      );
      passEncoder.setBindGroup(
        1,
        variablesBinding
      );
      passEncoder.dispatchWorkgroups(width, height);
      passEncoder.end();
      // commandEncoder.copyBufferToBuffer(gpuResultBuffer, 0, gpuInputBuffer, 0, array.byteLength);
    }
    commandEncoder.copyBufferToBuffer(
      GPU_RESULT_PIXELS_BUFFER,
      0,
      GPU_READ_BUFFER,
      0,
      data.byteLength
    );
    device.queue.submit([commandEncoder.finish()]);
    await GPU_READ_BUFFER.mapAsync(GPUMapMode.READ);
    return new Uint8Array(GPU_READ_BUFFER.getMappedRange());

    // return data;
  } catch (e: unknown) {
    console.log({ e });
    return data;
  }
};

window.addEventListener("DOMContentLoaded", bootstrap);
